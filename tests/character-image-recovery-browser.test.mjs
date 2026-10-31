import fs from 'node:fs';import http from 'node:http';import assert from 'node:assert/strict';import {chromium} from 'playwright';
const html=fs.readFileSync(new URL('../index.html',import.meta.url),'utf8');
const extract=name=>{const start=html.indexOf('function '+name+'(');return html.slice(start,html.indexOf('\nfunction ',start+1));};
const server=http.createServer((req,res)=>{res.setHeader('Content-Type','text/html');res.end('<style>img{display:block}#myCardsGrid>div>div:first-child{width:120px;height:160px;overflow:hidden}.ot-image-retry{width:100%;height:100%}</style><div id="myCardsGrid"></div>');});await new Promise(r=>server.listen(0,'127.0.0.1',r));
const browser=await chromium.launch();
try{const page=await browser.newPage();let offline=true,requests=0;await page.route('**/image.svg*',route=>{requests++;return offline?route.abort('internetdisconnected'):route.fulfill({contentType:'image/svg+xml',body:'<svg xmlns="http://www.w3.org/2000/svg" width="40" height="40"><rect width="40" height="40" fill="red"/></svg>'});});await page.goto('http://127.0.0.1:'+server.address().port);
await page.addScriptTag({content:'var state={settings:{lang:"en"},characters:{audit:{name:"audit",avatar:"/image.svg"}}};var PUBLIC_CARDS=[];var dom={};function t(k){return k} function escapeHtml(t){return t} function otIcon(){return ""} function passesLibraryFilter(){return true} function deferBackupRender(){return false} function makeLibraryCardActivatable(){} var opens=0;function loadOrCreateChatForCharacter(){opens++}\n'+['getCharacterRegistryKey','findPublicCardMetaByCharacter','resolvePublicCardAssetUrl','getLatestCharacterPreviewImage','installCharacterImageRecovery','markCoverLoaded','renderMyCards'].map(extract).join('\n')});
await page.evaluate(()=>renderMyCards());await page.locator('.ot-image-retry').waitFor();
assert.equal(await page.locator('img').isVisible(),false);
assert.equal(await page.locator('.char-img-btn').count(),1);assert.equal(await page.locator('.char-delete-btn').count(),1);
await page.waitForTimeout(1700);assert.equal(requests,2,'One bounded timed retry');await page.waitForTimeout(1700);assert.equal(requests,2,'Must not retry endlessly');
offline=false;await page.locator('.ot-image-retry').click();await page.waitForFunction(()=>document.querySelector('#myCardsGrid img').naturalWidth>0);
assert.equal(await page.locator('.ot-image-retry').count(),0);assert.equal(await page.locator('img').isVisible(),true);assert.equal(await page.evaluate(()=>opens),0,'Retry must not open chat');
assert.equal(await page.locator('.char-img-btn').count(),1);assert.equal(await page.locator('.char-delete-btn').count(),1);
offline=true;await page.evaluate(()=>{state.characters.audit.avatar='/image.svg?second';renderMyCards()});await page.locator('.ot-image-retry').waitFor();offline=false;
// The document-level online listener dispatches this same event to failed images.
await page.locator('img').evaluate(img=>img.dispatchEvent(new Event('ot-image-retry')));await page.waitForFunction(()=>document.querySelector('img').naturalWidth>0&&!document.querySelector('img').hidden);
console.log('Image recovery: controls retained, bounded retry, manual/online retry and click isolation passed');
}finally{await browser.close();server.close();}
