package com.hajimides.opentavern;

import android.util.Log;

import java.io.BufferedInputStream;
import java.io.BufferedOutputStream;
import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.InetAddress;
import java.net.InetSocketAddress;
import java.net.ServerSocket;
import java.net.Socket;
import java.net.URI;
import java.nio.charset.StandardCharsets;
import java.util.LinkedHashMap;
import java.util.Locale;
import java.util.Map;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicBoolean;

import okhttp3.MediaType;
import okhttp3.OkHttpClient;
import okhttp3.Request;
import okhttp3.RequestBody;
import okhttp3.Response;
import okhttp3.ResponseBody;
import okio.BufferedSink;

/**
 * Local reverse proxy bound to 127.0.0.1 only.
 *
 * Routes:
 *   OPTIONS /*                         -> CORS preflight
 *   GET  /health                       -> { ok, port, version }
 *   POST /v1/audio/speech              -> OpenAI-compatible TTS
 *   POST /v1/tts                       -> Fish Audio TTS
 *   ALL  /proxy/{scheme}/{host}[/*]    -> generic reverse proxy
 */
public final class LocalProxyServer {
    public static final int DEFAULT_PORT = 8787;
    public static final String VERSION = "1.0.2";
    private static final String TAG = "OTLocalProxy";
    private static final byte[] CRLF = new byte[]{'\r', '\n'};

    private final int port;
    private final OkHttpClient client;
    private final AtomicBoolean running = new AtomicBoolean(false);

    private ServerSocket serverSocket;
    private ExecutorService acceptExecutor;
    private ExecutorService workerExecutor;

    public LocalProxyServer() {
        this(DEFAULT_PORT);
    }

    public LocalProxyServer(int port) {
        this.port = port;
        this.client = new OkHttpClient.Builder()
                .connectTimeout(30, TimeUnit.SECONDS)
                .readTimeout(0, TimeUnit.SECONDS) // streaming / long chat
                .writeTimeout(60, TimeUnit.SECONDS)
                .followRedirects(true)
                .followSslRedirects(true)
                .build();
    }

    public int getPort() {
        return port;
    }

    public boolean isRunning() {
        return running.get();
    }

    public synchronized void start() throws IOException {
        if (running.get()) {
            return;
        }
        serverSocket = new ServerSocket();
        serverSocket.setReuseAddress(true);
        serverSocket.bind(new InetSocketAddress(InetAddress.getByName("127.0.0.1"), port));
        acceptExecutor = Executors.newSingleThreadExecutor(r -> {
            Thread t = new Thread(r, "ot-proxy-accept");
            t.setDaemon(true);
            return t;
        });
        workerExecutor = Executors.newCachedThreadPool(r -> {
            Thread t = new Thread(r, "ot-proxy-worker");
            t.setDaemon(true);
            return t;
        });
        running.set(true);
        acceptExecutor.execute(this::acceptLoop);
        Log.i(TAG, "Listening on 127.0.0.1:" + port);
    }

    public synchronized void stop() {
        running.set(false);
        if (serverSocket != null) {
            try {
                serverSocket.close();
            } catch (IOException ignored) {
            }
            serverSocket = null;
        }
        if (acceptExecutor != null) {
            acceptExecutor.shutdownNow();
            acceptExecutor = null;
        }
        if (workerExecutor != null) {
            workerExecutor.shutdownNow();
            workerExecutor = null;
        }
        Log.i(TAG, "Stopped");
    }

    private void acceptLoop() {
        while (running.get()) {
            try {
                final Socket socket = serverSocket.accept();
                socket.setTcpNoDelay(true);
                workerExecutor.execute(() -> handleClient(socket));
            } catch (IOException e) {
                if (running.get()) {
                    Log.w(TAG, "accept failed: " + e.getMessage());
                }
            }
        }
    }

    private void handleClient(Socket socket) {
        try (Socket s = socket;
             InputStream rawIn = new BufferedInputStream(s.getInputStream());
             OutputStream rawOut = new BufferedOutputStream(s.getOutputStream())) {

            HttpRequest req = HttpRequest.read(rawIn);
            if (req == null) {
                return;
            }

            if ("OPTIONS".equalsIgnoreCase(req.method)) {
                writeCorsPreflight(rawOut);
                return;
            }

            String path = req.pathOnly();
            if ("GET".equalsIgnoreCase(req.method) && ("/health".equals(path) || "/".equals(path))) {
                writeJson(rawOut, 200, "{\"ok\":true,\"port\":" + port + ",\"version\":\"" + VERSION + "\"}");
                return;
            }

            if ("POST".equalsIgnoreCase(req.method) && "/v1/audio/speech".equals(path)) {
                handleOpenAiTts(req, rawOut);
                return;
            }

            if ("POST".equalsIgnoreCase(req.method) && "/v1/tts".equals(path)) {
                handleFishTts(req, rawOut);
                return;
            }

            if (path.startsWith("/proxy/")) {
                handleGenericProxy(req, rawOut);
                return;
            }

            writeJson(rawOut, 404,
                    "{\"error\":\"Not Found. Use /health, /proxy/{scheme}/{host}/..., /v1/audio/speech, or /v1/tts.\"}");
        } catch (Exception e) {
            Log.e(TAG, "client error: " + e.getMessage(), e);
        }
    }

    private void handleOpenAiTts(HttpRequest req, OutputStream out) throws IOException {
        String key = headerOrBearer(req, "x-openai-key");
        if (isEmpty(key)) {
            writeJson(out, 401, "{\"error\":\"Missing API key. Send X-OpenAI-Key or Authorization: Bearer <key>.\"}");
            return;
        }
        Request upstream = new Request.Builder()
                .url("https://api.openai.com/v1/audio/speech")
                .post(RequestBody.create(req.body, MediaType.parse("application/json")))
                .header("Authorization", "Bearer " + key)
                .header("Content-Type", "application/json")
                .build();
        executeAndStream(upstream, out, "audio/mpeg");
    }

    private void handleFishTts(HttpRequest req, OutputStream out) throws IOException {
        String key = headerOrBearer(req, "x-fish-key");
        if (isEmpty(key)) {
            writeJson(out, 401, "{\"error\":\"Missing API key. Send X-Fish-Key or Authorization: Bearer <key>.\"}");
            return;
        }
        String model = firstNonEmpty(
                req.header("x-fish-model"),
                req.header("model"),
                "s2.1-pro-free"
        );
        Request.Builder b = new Request.Builder()
                .url("https://api.fish.audio/v1/tts")
                .post(RequestBody.create(req.body, MediaType.parse("application/json")))
                .header("Authorization", "Bearer " + key)
                .header("Content-Type", "application/json")
                .header("model", model);
        executeAndStream(b.build(), out, "audio/mpeg");
    }

    private void handleGenericProxy(HttpRequest req, OutputStream out) throws IOException {
        // /proxy/{scheme}/{host}[/{path...}][?query]
        String remainder = req.pathOnly().substring("/proxy/".length());
        if (remainder.isEmpty()) {
            writeJson(out, 400, "{\"error\":\"Usage: /proxy/{scheme}/{host}/{path}\"}");
            return;
        }

        int firstSlash = remainder.indexOf('/');
        if (firstSlash <= 0) {
            writeJson(out, 400, "{\"error\":\"Missing host. Usage: /proxy/{scheme}/{host}/{path}\"}");
            return;
        }
        String scheme = remainder.substring(0, firstSlash).toLowerCase(Locale.US);
        String afterScheme = remainder.substring(firstSlash + 1);
        if (!"http".equals(scheme) && !"https".equals(scheme)) {
            writeJson(out, 400, "{\"error\":\"scheme must be http or https\"}");
            return;
        }
        if (afterScheme.isEmpty()) {
            writeJson(out, 400, "{\"error\":\"Missing host\"}");
            return;
        }

        String hostPort;
        String upstreamPath;
        int hostEnd = afterScheme.indexOf('/');
        if (hostEnd < 0) {
            hostPort = afterScheme;
            upstreamPath = "/";
        } else {
            hostPort = afterScheme.substring(0, hostEnd);
            upstreamPath = afterScheme.substring(hostEnd);
        }

        if (!isAllowedHost(hostPort)) {
            writeJson(out, 403, "{\"error\":\"Host not allowed\"}");
            return;
        }

        String query = req.query == null ? "" : req.query;
        String url = scheme + "://" + hostPort + upstreamPath + query;

        RequestBody body = null;
        if (hasRequestBody(req.method)) {
            String ct = firstNonEmpty(req.header("content-type"), "application/octet-stream");
            final byte[] payload = req.body != null ? req.body : new byte[0];
            final MediaType mediaType = MediaType.parse(ct);
            body = new RequestBody() {
                @Override
                public MediaType contentType() {
                    return mediaType;
                }

                @Override
                public long contentLength() {
                    return payload.length;
                }

                @Override
                public void writeTo(BufferedSink sink) throws IOException {
                    sink.write(payload);
                }
            };
        }

        Request.Builder builder = new Request.Builder().url(url).method(req.method, body);
        copyForwardHeaders(req, builder);

        try {
            executeAndStream(builder.build(), out, null);
        } catch (IllegalArgumentException e) {
            writeJson(out, 400, jsonError("Invalid upstream URL: " + e.getMessage()));
        }
    }

    private void copyForwardHeaders(HttpRequest req, Request.Builder builder) {
        for (Map.Entry<String, String> e : req.headers.entrySet()) {
            String name = e.getKey();
            String lower = name.toLowerCase(Locale.US);
            // Do NOT forward Accept-Encoding / Content-Encoding.
            // If the client sets Accept-Encoding, OkHttp disables its transparent
            // gzip/deflate decompression and returns raw compressed bytes. This
            // proxy then re-chunks the body without Content-Encoding, so the
            // WebView tries to JSON.parse binary (error: Unexpected token '').
            // Letting OkHttp own encoding keeps chat SSE and non-stream summary JSON valid.
            if (isHopByHop(lower)
                    || "host".equals(lower)
                    || "content-length".equals(lower)
                    || "accept-encoding".equals(lower)
                    || "content-encoding".equals(lower)) {
                continue;
            }
            builder.header(name, e.getValue());
        }
    }

    private void executeAndStream(Request request, OutputStream out, String defaultContentType) throws IOException {
        try (Response response = client.newCall(request).execute()) {
            Map<String, String> headers = new LinkedHashMap<>();
            putCors(headers);

            String contentType = null;
            ResponseBody body = response.body();
            if (body != null && body.contentType() != null) {
                contentType = body.contentType().toString();
            }
            if (contentType == null) {
                contentType = response.header("Content-Type");
            }
            if (contentType == null) {
                contentType = defaultContentType;
            }
            if (contentType != null) {
                headers.put("Content-Type", contentType);
            }

            // Prefer chunked streaming so SSE works without buffering whole body.
            headers.put("Transfer-Encoding", "chunked");
            headers.put("Cache-Control", "no-cache");
            headers.put("Connection", "close");

            writeStatusLine(out, response.code());
            writeHeaders(out, headers);
            out.write(CRLF);
            out.flush();

            if (body != null) {
                InputStream upstream = body.byteStream();
                byte[] buf = new byte[16 * 1024];
                int n;
                while ((n = upstream.read(buf)) != -1) {
                    writeChunk(out, buf, n);
                }
            }
            // terminating chunk
            out.write(hexLen(0));
            out.write(CRLF);
            out.write(CRLF);
            out.flush();
        }
    }

    private static void writeChunk(OutputStream out, byte[] buf, int n) throws IOException {
        out.write(hexLen(n));
        out.write(CRLF);
        out.write(buf, 0, n);
        out.write(CRLF);
        out.flush();
    }

    private static byte[] hexLen(int n) {
        return Integer.toHexString(n).getBytes(StandardCharsets.US_ASCII);
    }

    private static void writeCorsPreflight(OutputStream out) throws IOException {
        Map<String, String> headers = new LinkedHashMap<>();
        putCors(headers);
        headers.put("Content-Length", "0");
        headers.put("Connection", "close");
        writeStatusLine(out, 204);
        writeHeaders(out, headers);
        out.write(CRLF);
        out.flush();
    }

    private static void writeJson(OutputStream out, int code, String json) throws IOException {
        byte[] body = json.getBytes(StandardCharsets.UTF_8);
        Map<String, String> headers = new LinkedHashMap<>();
        putCors(headers);
        headers.put("Content-Type", "application/json; charset=utf-8");
        headers.put("Content-Length", String.valueOf(body.length));
        headers.put("Connection", "close");
        writeStatusLine(out, code);
        writeHeaders(out, headers);
        out.write(CRLF);
        out.write(body);
        out.flush();
    }

    private static void writeStatusLine(OutputStream out, int code) throws IOException {
        String reason;
        switch (code) {
            case 200:
                reason = "OK";
                break;
            case 204:
                reason = "No Content";
                break;
            case 400:
                reason = "Bad Request";
                break;
            case 401:
                reason = "Unauthorized";
                break;
            case 403:
                reason = "Forbidden";
                break;
            case 404:
                reason = "Not Found";
                break;
            case 405:
                reason = "Method Not Allowed";
                break;
            case 502:
                reason = "Bad Gateway";
                break;
            default:
                reason = "HTTP";
                break;
        }
        out.write(("HTTP/1.1 " + code + " " + reason).getBytes(StandardCharsets.US_ASCII));
        out.write(CRLF);
    }

    private static void writeHeaders(OutputStream out, Map<String, String> headers) throws IOException {
        for (Map.Entry<String, String> e : headers.entrySet()) {
            out.write((e.getKey() + ": " + e.getValue()).getBytes(StandardCharsets.US_ASCII));
            out.write(CRLF);
        }
    }

    private static void putCors(Map<String, String> headers) {
        headers.put("Access-Control-Allow-Origin", "*");
        headers.put("Access-Control-Allow-Methods", "GET, POST, PUT, PATCH, DELETE, OPTIONS, HEAD");
        headers.put("Access-Control-Allow-Headers",
                "Content-Type, Authorization, model, X-OpenAI-Key, X-Fish-Key, X-Fish-Model, " +
                        "X-OT-Proxy-Token, Accept, Accept-Language, Cache-Control, " +
                        "x-api-key, anthropic-version, anthropic-beta, anthropic-dangerous-direct-browser-access");
        headers.put("Access-Control-Expose-Headers", "Content-Type, Content-Length");
        headers.put("Access-Control-Max-Age", "86400");
    }

    private static boolean isHopByHop(String lowerName) {
        return "connection".equals(lowerName)
                || "keep-alive".equals(lowerName)
                || "proxy-authenticate".equals(lowerName)
                || "proxy-authorization".equals(lowerName)
                || "te".equals(lowerName)
                || "trailers".equals(lowerName)
                || "transfer-encoding".equals(lowerName)
                || "upgrade".equals(lowerName);
    }

    private static boolean hasRequestBody(String method) {
        return !"GET".equalsIgnoreCase(method)
                && !"HEAD".equalsIgnoreCase(method)
                && !"OPTIONS".equalsIgnoreCase(method)
                && !"TRACE".equalsIgnoreCase(method);
    }

    private static boolean isAllowedHost(String hostPort) {
        try {
            String host = hostPort;
            int colon = hostPort.lastIndexOf(':');
            if (colon > 0 && hostPort.indexOf(']') < 0) {
                // host:port (not IPv6)
                host = hostPort.substring(0, colon);
            } else if (hostPort.startsWith("[")) {
                int end = hostPort.indexOf(']');
                if (end > 0) {
                    host = hostPort.substring(1, end);
                }
            }
            host = host.toLowerCase(Locale.US);
            if (host.isEmpty() || host.contains(" ") || host.contains("@")) {
                return false;
            }
            // Block cloud metadata / obvious SSRF targets
            if ("169.254.169.254".equals(host)
                    || "metadata.google.internal".equals(host)
                    || host.endsWith(".metadata.google.internal")) {
                return false;
            }
            // Basic parse validation via URI
            URI.create("http://" + hostPort + "/");
            return true;
        } catch (Exception e) {
            return false;
        }
    }

    private static String headerOrBearer(HttpRequest req, String customHeader) {
        String custom = req.header(customHeader);
        if (!isEmpty(custom)) {
            return custom.trim();
        }
        String auth = req.header("authorization");
        if (auth == null) {
            return null;
        }
        if (auth.regionMatches(true, 0, "Bearer ", 0, 7)) {
            return auth.substring(7).trim();
        }
        return null;
    }

    private static boolean isEmpty(String s) {
        return s == null || s.trim().isEmpty();
    }

    private static String firstNonEmpty(String... values) {
        if (values == null) {
            return null;
        }
        for (String v : values) {
            if (!isEmpty(v)) {
                return v;
            }
        }
        return null;
    }

    private static String jsonError(String message) {
        String escaped = message
                .replace("\\", "\\\\")
                .replace("\"", "\\\"")
                .replace("\n", "\\n")
                .replace("\r", "");
        return "{\"error\":\"" + escaped + "\"}";
    }

    /** Minimal HTTP/1.1 request reader. */
    private static final class HttpRequest {
        final String method;
        final String rawTarget;
        final String query;
        final Map<String, String> headers;
        final byte[] body;

        private HttpRequest(String method, String rawTarget, String query,
                            Map<String, String> headers, byte[] body) {
            this.method = method;
            this.rawTarget = rawTarget;
            this.query = query;
            this.headers = headers;
            this.body = body;
        }

        String pathOnly() {
            int q = rawTarget.indexOf('?');
            String p = q >= 0 ? rawTarget.substring(0, q) : rawTarget;
            if (p.isEmpty()) {
                return "/";
            }
            // collapse trailing slash except root
            if (p.length() > 1 && p.endsWith("/")) {
                return p.substring(0, p.length() - 1);
            }
            return p;
        }

        String header(String name) {
            return headers.get(name.toLowerCase(Locale.US));
        }

        static HttpRequest read(InputStream in) throws IOException {
            String requestLine = readLine(in);
            if (requestLine == null || requestLine.isEmpty()) {
                return null;
            }
            String[] parts = requestLine.split(" ", 3);
            if (parts.length < 2) {
                return null;
            }
            String method = parts[0];
            String target = parts[1];

            Map<String, String> headers = new LinkedHashMap<>();
            String line;
            while ((line = readLine(in)) != null && !line.isEmpty()) {
                int idx = line.indexOf(':');
                if (idx > 0) {
                    String name = line.substring(0, idx).trim().toLowerCase(Locale.US);
                    String value = line.substring(idx + 1).trim();
                    headers.put(name, value);
                }
            }

            String path = target;
            String query = "";
            int q = target.indexOf('?');
            if (q >= 0) {
                path = target.substring(0, q);
                query = target.substring(q); // includes '?'
            }

            byte[] body = new byte[0];
            String cl = headers.get("content-length");
            if (cl != null) {
                int len;
                try {
                    len = Integer.parseInt(cl.trim());
                } catch (NumberFormatException e) {
                    len = 0;
                }
                if (len < 0) {
                    len = 0;
                }
                // Cap at 32 MiB for request bodies (chat payloads are small; images rare)
                if (len > 32 * 1024 * 1024) {
                    throw new IOException("Request body too large");
                }
                body = readFully(in, len);
            } else if ("chunked".equalsIgnoreCase(headers.get("transfer-encoding"))) {
                body = readChunked(in);
            }

            return new HttpRequest(method, path, query, headers, body);
        }

        private static byte[] readFully(InputStream in, int len) throws IOException {
            byte[] buf = new byte[len];
            int off = 0;
            while (off < len) {
                int n = in.read(buf, off, len - off);
                if (n < 0) {
                    break;
                }
                off += n;
            }
            if (off == len) {
                return buf;
            }
            byte[] shorter = new byte[off];
            System.arraycopy(buf, 0, shorter, 0, off);
            return shorter;
        }

        private static byte[] readChunked(InputStream in) throws IOException {
            ByteArrayOutputStream bos = new ByteArrayOutputStream();
            while (true) {
                String sizeLine = readLine(in);
                if (sizeLine == null) {
                    break;
                }
                int semi = sizeLine.indexOf(';');
                String hex = (semi >= 0 ? sizeLine.substring(0, semi) : sizeLine).trim();
                int size;
                try {
                    size = Integer.parseInt(hex, 16);
                } catch (NumberFormatException e) {
                    break;
                }
                if (size == 0) {
                    // trailers
                    String t;
                    while ((t = readLine(in)) != null && !t.isEmpty()) {
                        // ignore
                    }
                    break;
                }
                byte[] chunk = readFully(in, size);
                bos.write(chunk);
                // consume trailing CRLF
                readLine(in);
            }
            return bos.toByteArray();
        }

        private static String readLine(InputStream in) throws IOException {
            ByteArrayOutputStream bos = new ByteArrayOutputStream();
            int prev = -1;
            while (true) {
                int b = in.read();
                if (b < 0) {
                    if (bos.size() == 0) {
                        return null;
                    }
                    break;
                }
                if (b == '\n') {
                    break;
                }
                if (prev == '\r') {
                    bos.write(prev);
                }
                if (b != '\r') {
                    bos.write(b);
                    prev = -1;
                } else {
                    prev = b;
                }
                if (bos.size() > 64 * 1024) {
                    throw new IOException("Header line too long");
                }
            }
            return bos.toString(StandardCharsets.US_ASCII.name());
        }
    }
}
