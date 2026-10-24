# P5 记录化存储与恢复实施设计

日期：2026-10-23。依据：流式备份计划第 9 节、1.125 GiB 正式恢复 OOM（第 47 节）。本设计是必要实现的拆分，不代表产品已经切换存储。

## 约束与数据布局

全链路不得恢复为整库 `state`／单个 main 记录。最终同一个数据库升级到 schema 3，增加控制表、generation 表、记录索引、不可变 payload 元数据和分块数据。实现基础模块时必须显式传入测试数据库名，不自动打开或升级用户库。页面接入另行提交。

- 控制表只存活动 generation、revision、writer／commit ID。generation 是一个完整逻辑快照，包括按本机优先规则合并后的结果。
- 每个 generation 的记录索引以 `[generationId, recordKey]` 为主键。recordKey 是调用层编码的类型和稳定位置，不直接变成 JS 属性。
- payload 是不可变、可共享的数据，按最多 240 KiB 的 Uint8Array 块写入；每次写入等待事务完成才读取下一块。大小使用安全整数，序号连续，不存在单记录／整库串接 API。
- 新 generation 可以引用旧 generation 的已封存 payload；只复制轻量索引并增加引用计数，不复制全部聊天文本。修改后的消息生成新 payload。避免每次自动保存重写整库正文。
- 应用层拆分对话目录／元数据、每条消息、用户／助手版本、角色、世界书条目、设置及大附件。大型实体的分块落盘并不等于可整块读取；后续解码和页面载入必须沿实体／字段边界按需读取。

## 事务与生命周期

1. 读取当前 head；创建 staging 时及发布时都校验预期 head。创建成功不是写权限永久有效，其他页先发布后本次发布必须冲突失败。
2. 每条记录先创建未完成描述，再逐块写入；输入生成器异常、取消、块超预算或写盘失败使 generation 失效，不能再封存／发布。
3. 所有记录结束且调用层确认完整解析、计数及语义校验后，封存 staging。封存后内容不可再修改。
4. 在单个短事务内再次比较 head 并发布新 generation。失败、断电、QuotaExceeded 或冲突不得改变活动 generation。未发布内容永远不能用于普通启动。
5. 读取者固定一个已发布 generation 并登记持久读租约。切换后可继续读取旧 generation；释放后才能回收。数据读取逐块执行，索引遍历也不读出全库。
6. 回收先原子标记 generation 为 deleting，检查它既非活动也无读租约；分批删除索引并递减 payload 引用计数，零引用 payload 才清理数据块。崩溃后可继续 deleting 回收。不会凭时间猜测读者已退出。

第一批采用持久读租约，异常退出会留下租约而保留数据，优先保证不误删。自动恢复遗留 staging／读租约须在后续页面层用跨页 Web Locks 证明拥有者已经退出；在这项完成前不自动清理未知拥有者，也不能宣称磁盘回收完整。未完成迁移或共享的 payload 不能用整库 clear 清除。

## 迁移、恢复与页面接入顺序

A. 独立存储事务基础：真实 IndexedDB 浏览器验证 CAS、失败不发布、跨连接重启、稳定读取、共享 payload、分批回收和中断重试。此批不改变页面 schema 或生产加载入口。

B. 增量记录格式与解析：严格 JSON 语法与现有重复键最终值语义一致；遇到对话消息／版本边界即写 staging，不积累完整对话。重复字段、无效记录、跳过的本地冲突 ID 及危险键处理必须有明确回滚／覆盖规则。设置确认可以发生在解析完成后，确认前只存在不可见 staging。合并时从固定本机 generation 引用本地 payload，新增内容来自导入 staging；不覆盖本地冲突项。生成器背压限制未提交块数量。

C. 迁移与普通保存：首次成功迁移前保留旧 main，迁移中断后继续使用旧库；校验完成后才原子写入新活动 head。旧 main 的 IndexedDB structured clone 不能流式读取，旧库迁移仍受历史 main 大小约束，须用已成功的 576 MiB 旧 APK 库实测。新库启动不能回退读取陈旧 main；旧 APK 显式 schema 1／2 打开应失败，不能写坏新库。迁移成功后的旧快照保留／密钥清除、空间预检和后续回收必须单独验证。

D. 按需加载与日常使用：启动只加载目录和必要设置；切换对话、分页历史、版本切换、全文搜索、生成上下文、摘要、角色／世界书编辑均需显式异步加载，禁止以空数组占位后被保存当作真实空历史。脏实体及已加载区间有明确标记；保存引用未加载记录，仅读写实际变化实体。禁止通过 Proxy 同步伪装异步磁盘读取。导出固定已发布 generation，遍历记录序列化原 v4 格式；导出前先保存脏数据。

E. 回到 P4：原 1,208,088,293 字节失败样本必须实际完成恢复、落盘、重启、合并、修改后保存和再次导出哈希验证；覆盖旧库迁移、低内存及原有取消／多页冲突／密钥语义。物理真机保持待测，不用新增存储单元测试代替。

## 磁盘与失败边界

恢复新增内容需要足够 staging 空间；引用本地 payload 不重复其正文。取消后仅清理本次 staging，不能触碰用户的当前 generation 或其他页任务。发布之后取消不能反转已提交结果。回收删除操作逐事务可恢复；持久读租约、旧 main 和被引用 payload 的保留空间要纳入存储信息。单标量仍沿用 256 MiB 校验边界，不承诺任意大单字符串的渲染或编辑。

## P5-B 首批实现边界

`json-record-reader.mjs` 现在以带背压的 sink 事件读取 JSON；容器由句柄表示，标量按最多 240 KiB 块传递，严格校验语法、字符串转义、数字文法、深度及 256 MiB 标量预算。UTF-8 保留旧 FileReader／TextDecoder 的替换语义，并将存入记录的字节规范为有效 UTF-8。键按一个标量解析，但祖先容器的已解码键会保留在深度受限的栈中；极端大键深度嵌套仍有额外内存开销，不能宣称所有输入的总内存恒定。不把消息、对话或根对象拼回内存。

`json-record-tree.mjs` 将输入保存为中间 JSON 记录树。消息和嵌套版本／字段成为独立节点，容器有序边单独保存；对象查找从最后一条边开始，保持重复键的最后值语义，包括重复整个 conversations 集合。树读取提供成员迭代、按位置／键查找、标量块读取；重建对象必须带字节预算（默认 8 MiB），防止无意重建整库。危险键仅作为索引数据，重建使用 own data property，不能污染原型；应用导入时仍须执行原有净化策略。

解析成功只封存 staging，调用方完成 v4 语义验证／本机优先合并后才有资格发布。解析或源 IO 异常、取消会清理本次 staging。此格式是导入中间表示；还需实现应用实体索引、重复／无效实体处理、旧格式归一化、按本机优先规则投影为最终 generation，以及正式页面接入。记录树的读写证明不能代替这些集成步骤。


## P5-B 恢复策略接入约束

封存输入通过创建句柄私有读取，不先发布。投影写入器为来源节点分配独立命名空间并共享标量 payload；归一化产生的新元数据可以与原正文引用组成新对象。恢复业务模块负责选择与计数、本机优先、顺序、快照封存，并通过必需策略接口交给应用实现消息历史归一化、正则比较和确认后的设置解析。接口不存在时失败，不能静默跳过。

正式接入前须以现有页面函数为对照完成逐记录归一化差分。恢复策略专项中的归一化替身仅用于隔离验证目录规则，不能用于生产。大字段比较、版本关联和跨消息引用需保持按记录读取，不能为调用旧 normalizeConversation 再重建整个对话。


## 消息历史适配实现边界

RecordValue 提供按记录的可变元数据视图，字段值保持原引用；clone 隔离已读取元数据而共享不可变正文。记录字符串比较逐段处理真实 JSON 字符语义，数组 String 转换生成可回压的标量流。normalizeRecordMessageHistory 负责已有消息历史／恢复／收藏逻辑，保持原有版本选择和 ID 生成顺序，含大量 pending 消息的恢复不受单次函数参数上限影响。

该历史步骤前须完成对话头部与群聊迁移，后须完成摘要范围恢复、ID 校验和过期状态处理，才构成可交给恢复策略的 prepareConversation。当前尚未满足这一完整契约。原失败文件上的新历史流程因自动审批用量限制未执行，不能用上一批仅记录树落盘结果替代。

会话头部适配已由 `record-conversation-header.mjs` 实现，须在历史归一化前运行；pending 恢复先于群聊发言者选择。角色正文／头像引用共享，名称与群控制字段属于解码元数据。215 组当前页面差分通过；摘要处理、正式策略组合和页面接入仍未完成，见计划 54／验证 40。

摘要适配 `record-summary.mjs` 已具备按窗口计算既有 UTF-16 双哈希、覆盖恢复与失效判定；空摘要不扫描历史，消息修订按一轮缓存。头部→历史→摘要在真实隔离 IDB 的多 MiB 字段守卫下通过组合差分，但 prepareConversation 的私有 staging 生命周期及正式页面仍待接入，见计划 55／验证 41。

## 完整准备适配器现状（计划 56）

`record-conversation-prepare.mjs` 现将头部、历史、摘要组合为真实 prepareConversation，持有派生私有 staging 到合并投影完成，close 清理资源。sanitize 元数据视图在指纹前过滤危险／派生字段；数据错误显式跳过，存储、取消、资源错误传播。原 1.125 GiB 文件在桌面隔离库完成准备、结果发布、输入清理、新页哈希验证；早期 history-only 待测状态已被更完整验证替代。此进度仍不包含正式设置策略、用户库迁移及页面按需加载。

记录化设置策略已补齐（计划 57）：普通设置和密钥／正则选择分开，预设保持独立导入，世界书绑定按合并结果过滤。无 ID 正则正文按规范 JSON 分段精确比较，哈希碰撞不影响正确性。prepareConversation、compareRegex、resolveSettings 三个接口已有真实隔离 IDB 组合验证；接下来实施用户库迁移和按需应用层，不能直接把记录树重建成整个 state。

## 同库迁移基础现状（计划 58）

snapshot-record-migration 显式升级同库 schema 3，保留 snapshots/main，以无 head 时的一次旧 main 读取为源，流式写入新记录树、封存检查后 CAS 发布。已有 head 时不再请求 main。原始与包装快照、48 MiB 正文／版本、失败重试／竞争／页面中断均有隔离浏览器证据。迁移保留原业务结构与设置，后续应用层加载负责对应的版本适配；本批并未完成实体索引／脏实体保存或页面启动。

旧 main 首次 structured clone 的内存约束仍存在；原 main 保留会继续占空间并可能含旧密钥，须在确定迁移／回退策略后接既有禁存密钥清理。崩溃后遗留 ready generation 暂不删除，等待拥有者存活证明。不得把这些剩余项隐藏为已完成迁移验收。

## 按需读取现状（计划 59）

record-snapshot-reader 固定 published generation，目录只缓存实体键／引用，消息和版本按位置分页。不可变句柄归属于一个租约，部分字段读取携带 present 和合计预算，未请求字段不制造占位值。project 共享未读取正文，弱句柄映射不强保留所有已访问消息。目录索引仍随实体数增长；实体级索引与脏字段保存尚未完成，保存时不得重写部分投影为完整实体。

## 显式保存正确性入口（计划 60）

stageRecordSnapshotPatch 从固定快照接受明确字段与数组操作，未加载字段保留引用，copy 捕获操作时的版本；所有修改先验证，最终只封存，发布另行 CAS。输入只复制 JSON 容器、共享文本。初版仍通过 writer.copy 复制完整未变子树的索引／容器元数据，且编辑数组会展开引用；后续必须以继承索引／结构共享或实体索引消除此成本，才满足日常保存目标。正文无复制的测试不代表该性能要求已完成。

## 继承与数组范围保存现状（计划 61／62）

上述保存初版的两项索引成本已补齐：经过净化的 generation 可继承当前固定基准，未变子树不再逐条复制索引；修改数组以范围和新节点表达，不先加载全部历史。持久基准依赖防止祖先被提前回收，链长最多 16，之后完整投影压实；可显式 inherit:false 强制脱离旧代。原始解析／旧迁移根首次保存须完整净化。

数组范围为内部路由，每段拥有源引用和边界；应用仍通过分页／字段句柄读取普通逻辑数组。缓存只覆盖固定数量的小元数据及路由，正文不缓存；预算核算与是否命中无关。记录回收前，被删除的旧内容仍可能保留在基准代，敏感字段清除须完整投影后结合租约／拥有者证明回收，不能把逻辑删除称为物理擦除。

局部写入专项已覆盖 500 次数组差分、1000 条消息组合编辑、16 次稀疏保存、自动压实及重新打开。正式页面的实体脏操作队列、版本适配、启动／按需功能、稳定版本导出和拥有者证明仍未完成；这部分依旧是 C／D 的剩余工作，E 的设备验收尚不能替代。

## 拥有者生命周期现状（计划 65）

`openOwnedRecordStore({ databaseName })` 是应用后续接入的 schema 3 连接入口：在创建任何持久租约或 staging 前取得唯一 UUID 的生命周期 Web Lock，底层记录其 ownerId。所有事务（包括旧 main 的迁移读取）通过 owner.run 计入接受集合。显式 close 是异步的，先禁止新事务，再等已接受事务结束、关闭连接并释放锁；外部生成器后续 IO 被拒绝。应用应先结束正常读写／释放租约再 close，强制 close 后剩余持久资源由恢复器处理。

`store.recoverAbandonedOwners({ signal })` 只通过独占锁可用性证明退出；在同一锁内删除死读租约并检查、标记未发布 staging，然后使用可恢复的分批 GC。存活其他读者、基准依赖、活动 head 均阻止删除；published 代、未知归属以及不支持 Web Locks 的环境保守保留，不靠超时猜测。关闭页面、并发清理、部分输入、失败重试和迟到写入已在桌面真实浏览器验证。

这替代前文“等待拥有者证明”的底层缺口，但恢复调用尚未接入正式启动流程。正常保存的历史代保留策略、旧 main／旧密钥清理、存储占用提示和设备迁移验收仍须单独实施。显式修改队列和固定版本导出基础亦已实现（计划 63／64），正式页面整库模式还未替换。

## 旧快照与已发布历史回收现状（计划 66）

异常拥有者恢复与 published 历史清理为两个显式动作。collectObsoleteGenerations({ expectedHead }) 只回收当前 head 之外无读者、无依赖的已发布代；先处理叶代、再释放祖先。并发发布使本轮停止，已标记删除的批次仍可恢复。消息的 responseVersions 等业务历史仍是当前树内容，不等同于可回收的存储提交。

retireLegacySnapshot({ expectedHead }) 由应用在完成迁移及业务复核后调用。先以 key count 判断 main 是否仍存在，再固定并分块复读指定代，验证根形状／记录长度；释放读者后以 head CAS 删除旧 main。失败／取消／并发版本变化保留旧副本，主值从不再次 structured clone。已删除时仅查元数据，迁移 current 的 legacyRetained 同步反映真实存在性。它不负责重新证明所有字段的业务含义或原始哈希一致性。

禁存密钥的应用接入应显式删除字段并 inherit:false 完整投影，再处理旧 main 与过时代；被其他页面读者或继承依赖保护的数据必须继续保留，不能绕过保护强删。该顺序已有合成 key 和正文／版本的隔离验证，页面开关／恢复确认／启动调度与设备验收尚未接入。统计验证字节不得当作底层磁盘释放字节。

## 应用启动边界现状（计划 67）

页面现打包 `OpenTavernRecords.openRecordApplication`，仅显式调用才打开数据库。应用对象统一拥有连接、编辑会话和读者；acquireStartup 返回首屏设置投影、版本元数据及目录句柄，acquireRead／acquireBackup 与保存队列共享明确的提交版本。关闭拒绝未保存操作或活跃读者，失败释放可重试。不要用该部分投影构造假的完整 state。

空库初始化要求调用方先确认旧 OPFS／localStorage 等所有候选来源均空，再传 confirmedEmpty:true 与仅含空集合的默认快照工厂。既有记录 head 优先，旧 main 仍走迁移；启动维护故障独立暴露，实际数据读取失败不能退回空状态。新应用 API 的迁移结果是打开时的来源记录，当前保存版本以 status.head 为准。

正式 initState／目录渲染／聊天加载／其他同步业务消费者仍在旧路径。后续须逐个改为显式句柄／异步窗口读写，再统一切换正式启动；业务版本准备和回退来源判断仍由应用接入层落实。当前打包与应用启动专项通过不等于生产页面已采用记录化存储。

## 目录与会话读取窗口现状（计划 68）

acquireConversationView 固定应用 revision 和存储读租约，返回显示目录、消息窗口、用户／助手版本分页、显式正文读与正文预览。messagePage 的 before／nextBefore 始终指向该固定 view 的原数组位置；过滤 system／临时隐藏行不改变动作索引。扫描量、元数据和正文分别有上限，未消费索引留给下一页；hasEarlier:true 且 items 为空也可能表示本段均为隐藏行，不代表历史已经结束。

窗口正文的 present／deferred 明确区分已完整读取和未读取，附件／usage 仍为句柄；readBody 才可提供完整编辑输入，预算不足必须失败。textPreview 只用于显示，明确 truncated，绝不能回写成完整正文。行句柄只能用于所属 view，view 释放前所有读取必须结束，保存仍须验证应用 revision。

正式会话目录 HTML 已共用同一个只依赖显示行的渲染器；角色筛选和动作分发仍使用原页面逻辑。新读取窗口尚未取代正式聊天气泡及业务消费者，版本切换／搜索／生成／摘要等接入仍是未完成项。

## 消息编辑写入边界现状（计划 69）

`app.enqueueMessageEdit({ expectedRevision, conversationKey, messageIndex, content, mode, confirmTruncate })` 对固定快照规划用户／助手编辑，只返回入队 revision、changed 与 effects。消息索引属于调用方 view，必须连同该 view 的 token 使用。相同正文是无变化；未来视图若已改变，即使正文相同也不能绕过 token 校验。操作成功后须 flush，失败重试 flush，不重复调用业务编辑来重放 splice。

历史和 pending 回复使用 copy 操作按批次顺序捕获，未改正文／附件共享原记录。用户版本比较使用有界字符串流，可能扫描候选用户正文，不能称为所有正文零读取。编辑需要完整的新字符串；预览不能回写。规划扫描会话头字段以建立关联，但不加载整个会话正文。

调用方须先完成会话历史与摘要规范化。该操作维护已验证的摘要依赖失效，不重复读取全部正文做指纹校验。effects 是应用待完成的行为契约，不是已执行的事件：保存后还须处理 MVU、世界书缓存、通知／生成及渲染。正式 UI 仍用旧编辑逻辑，版本切换和生成失败恢复尚未迁移。

## 回复版本写入边界现状（计划 70）

`app.enqueueResponseSwitch({ expectedRevision, conversationKey, messageIndex, versionIndex })` 固定原视图，先保存当前活动版本，再以 copy 恢复所选消息及用户关联，最后倒序删旧子回复、插入所选子回复并同步所选版本。返回的 effects.messageIndex 已计算删除／插入造成的位置变化，不可继续使用旧原数组位置。相同版本返回 changed:false，不触发隐式保存。

没有自身历史的所选子回复在恢复时补建，已有子历史包含的旧字符串版本及小型元数据会归一化；不整段加载正文和附件。异常嵌套数组消息快照要求先规范化后重试，预算超限不会接受部分操作。顶层历史及摘要覆盖仍须预先准备。共用 enqueuePlannedChange 保证规划取消／释放失败不入队，成功入队后按 flush 保存，后续失败不重放业务动作。

effects 只表达 MVU 重建、缓存失效、历史面板刷新及用户输入变化，正式 UI 消费者尚未切换。世界书计时状态仅在用户版本改变时删除，旧版本无用户关联不会改动用户输入。

## 消息窗口与交互控制器现状（计划 71／72）

正式旧页面四条渲染路径现共用纯显示消息行布局；新 record-conversation-controller 管理一个固定租约、有限显示行和一份完整编辑草稿，record-conversation-pane 负责真实 DOM 交互。窗口按行数、已加载正文和元数据三种预算裁剪；历史查看只持有当前版本页。readBody 可选择 content，避免为编辑正文读取同条消息的大 cot；明确缺失字段与 deferred 始终区分。

导航取消只作用于本次读操作，不把租约绑定到一次短请求的 AbortSignal。新视图安装后旧租约清理失败保留在清理集合，后续显式重试；不能把已关闭的旧视图当作回滚目标。编辑／保存期间禁止导航，失败保留草稿和操作阶段。

保存采用 save→effects→refresh 状态。配额失败重试 flush，刷新失败重试视图读取；effects-failed 已经持久化，普通重试保存不重放效果。显式重试效果传递相同 receipt ID，宿主必须幂等去重事件／生成；刷新前的效果可通过宿主协调器更新派生状态。关闭拒绝草稿或未处理提交，不隐式丢弃。

正式启用必须提供真实 runMutation、canMutate、onCommitted 和显示格式化器。控制器的编辑／版本动作已验证，但 MVU、宏上下文、角色／群聊、附件、其余动作、前端事件与生成／恢复没有因为 DOM 消费者存在而自动完成。禁止把测试中的空效果或简化纯文本格式化器接为正式功能。

## 显示依赖读取现状（计划 73）

view.displayContext(row)／readAvatar(context)／readRegex(context,{ includeScript }) 共用 view 固定快照；context 仅在所属 view 有效。显示投影不是可保存实体，内部开关按读取时值保存，不能通过修改投影改变私有来源选择。头像独立预算，关闭时零图片读取；静态 PUBLIC_CARDS 与 URL 解析由宿主承担。

正则来源按旧优先级从 settings、活动 preset 和消息 speaker 对应的 card.extensions.regex_scripts 读取。扫描先检查头字段，宿主必须提供原 placement／phase／edit／depth 谓词；只有适用规则才解码执行所需字段。禁用及非活动规则正文保持句柄。规则扫描数量和总字节预算分别有上限，不截断规则正文，不超限后回退为部分规则集。已规范化的 preset ID 与角色名是读取前提；不支持的预设库只读回退，不在显示时迁移或写盘。

此接口尚未构成完整显示环境。宏、MVU、TavernHelper／远程 HTML、小组件 RPC 及实际消息控制器的格式化器仍须显式适配；严禁把上下文投影伪装成完整 conv／state 以绕过这些依赖。

## 正则执行的显式依赖边界（计划 74）

实际 formatMessage／applyRegexScripts 接受 context.regexEnvironment。环境的 scripts、characterName、userName 与 rewriteReplacement／replacePlaceholders／renderEmptyMatch 都必需；context.depth 也必需。显式路径不读取全局设置、活动预设或完整会话，不回退旧宏／组件函数。三个回调必须同步返回字符串，宿主应提前按需取得异步资料；依赖缺失、Promise 和适配失败都报错。

readRegexDepth(row) 只扫描固定快照上目标及其后 role，返回精确 depth 与读量；最大扫描数和总字节预算是拒绝边界，不是截断后采用部分计数。它不缓存整个历史，宿主后续可在单个固定 view 内合并同窗口深度计算。该入口与显示来源已有实际函数衔接测试，真实宏／MVU／远程资源／组件适配和正式记录页面启用仍待完成。

## 显示宏读取与执行边界（计划 75）

view.readMacroContext(row) 返回固定版本的原始显示宏资料，默认总读取 2 MiB 和 10000 条头记录扫描上限。当前发言者与消息发言者分别解析；系统／历史后提示覆盖有效时不读角色对应大字段。作者注释、局部变量、MVU current 是完整的有界字段读取，不截断为假值。存在 MVU 时必须是版本 1 且 initial／current 为对象，生命周期准备由业务层完成，显示端不调用旧初始化或恢复扫描。

createExplicitDisplayPlaceholderReplacer(sources,{lookupWorldInfo,promptSeed}) 返回可直接作为 regexEnvironment.replacePlaceholders 的函数。它保留旧显示宏的只读局部变量、空 history、角色名与用户名参数、每次独立 pick 计数；真实 MVU 模板通过同一个解释器执行。来源中的局部变量和 MVU 数据在创建环境时捕获，不依赖调用方以后修改投影。显式模式拒绝 allowStVarMutations:true。

lookupWorldInfo 必须是已准备、同步的真实查询函数；声明式模板不再为此强制读取完整 conv，但世界书记录来源、全局角色筛选、重复条目和 exact／partial 选择尚待接入。当前接口也不负责 MVU 初始化／重建／事件或持久化。调用方不能用空查询或测试替身启用正式产品。

## getwi 查询准备边界（计划 76）

view.prepareWorldInfoLookup(row,{names,maxScan,maxMetadataBytes,maxFingerprintBytes,maxContentBytes,signal}) 为最多 200 个名字返回同步 lookup。只物化最终匹配正文，重复名字／同条多名共用结果；准备完成后 lookup 不再依赖活动租约。名字 trim 后匹配，空名字返回空文本，未准备的非空名字报错；已准备但不存在才返回空文本。

不能仅扫描命中条目：旧 MVU 收集器按标签＋完整正文的 32 位指纹去重，碰撞也影响选择。字符串内容通过 scalarTextFingerprint 流式计算，扫描字节和最终正文预算独立，结果超限不降级成截断文本。非字符串内容受元数据预算约束后按旧 String 规则处理。字典 entries 通过有界 objectEntries 保持数字键与重复键语义。

全局独有书按会话所有角色匹配 names／tags 后应用排除，静音角色不剔除；局部绑定绕过该筛选。其余来源顺序、rawCard.data 优先、重复指纹首条及最后 exact／首个 partial 保持旧规则。模板依赖名字的自动发现与一次性宏展开仍需接入，当前不能用未知名字返回空文本来掩盖未准备状态。

## 记录消息正则准备器（计划 77）

prepareRecordMessageRegexContext(view,row,{rewriteReplacement,renderEmptyMatch,processingPhase,promptSeed,budgets,signal,maxPreparedBytes}) 返回给 formatMessage 的显示 context。它读取 snapshot editedAt 和准确 depth，筛选有效规则，先一次性 ST 展开，再仅探测 MVU 选中分支的 getwi，异步批量读取世界书，最后完成替换文本。prepared context 属于一次显示准备，重用它不会重新随机；需要重新抽取显示随机值时重新准备，不跨 view 混用资料。

宏与资源步骤在 prepare 中已经实际完成，交给同步格式化器的透传回调用于避免执行第二遍。空匹配组件仍由宿主真实回调提供。无有效规则不加载宏资料。maxPreparedBytes 默认 8 MiB，计入中间与最终替换文本；显式宏自身及 MVU 末尾插值也有追加前预算。超限失败不返回半成品。

这些限制尚未覆盖正则对完整正文的所有扩张或 HTML／组件渲染，正式记录窗口启用前仍须处理对应边界和真实资源／组件来源。既有正式旧页面继续用原调用路径。

## 显式正则输出边界（计划 78）

regexEnvironment 可提供 maxOutputCodeUnits 与 maxReplacementSteps；默认分别为 8 Mi UTF-16 单位和 200000。异步准备器接受同名参数，并将宏中间结果上限收紧到对应输出上限。同步执行在追加片段前计量捕获展开、match 替换和整体结果；trim 命中也使用同一次调用的步骤预算。每次调用独立计数，不修改已准备 context。

输出超限／步骤耗尽明确失败，不省略规则、不回退旧全库格式化。组件返回值加 Markdown 围栏前检查，但宿主组件回调自身仍须有界；检查返回值不能防止回调内部的巨量分配。命名捕获和 Unicode 零长度匹配保持原行为。单次 RegExp.exec 耗时、HTML 转换和 iframe 运行尚不受这些限制，不能把本接口视为完整内存或执行时间隔离。

## 消息标签脚本读取边界（计划 79）

view.readMessageTagScripts(context,{maxBytes,maxFingerprintBytes,maxScripts,signal}) 要求本视图 displayContext，使用其私有消息角色句柄；不接受外部构造的角色投影。返回启用且去重后的必要脚本字段，以及 scanned／bytesRead／fingerprintBytes。去重保留旧 JS ID 转换与正文签名规则，禁用条目同样占据去重键。

无 ID 大正文通过 scalarTextFingerprint 的 edgeCodeUnits:80 流式扫描，长度／首尾不包括哈希 prefix，且故意保留 UTF-16 slice 可能拆开代理对的语义。已知 ID 的禁用／重复正文跳过读取。非标非字符串正文仍受字段读取预算约束后按旧 String 语义转换。共用实际组件解析器消费脚本数组；解析器不代表最终 HTML 注入、宿主脚本执行或 iframe RPC 已完成迁移。

## 资源回调的实际实现（计划 80）

对显示 context 调用 readMessageTagScripts 后，将 scripts 交给 collectMessageTagWidgetsFromScripts，再用 createExplicitMessageTagWidgetRenderer 捕获解析结果。返回函数可直接作为 prepareRecordMessageRegexContext 的 renderEmptyMatch。它不依赖后续快照读取；名字分隔、首组件优先、PLAYER_NAMES 首处替换、美元语义保持旧行为，输出和名字段数超限明确失败。

createExplicitRegexRemoteHtmlRewriter 要求宿主提供真实 cache 对象，仅捕获自有文本值，返回 rewriteReplacement。未命中保持原文本，命中时内联 HTML 并计入 12 单位围栏开销。两者捕获字符串而不保留可变对象引用，准备后不会随缓存或投影修改而改变。默认准备／输出预算各 8 Mi UTF-16 单位；这些预算与记录读取的字节预算分别计量。

接口只完成资源替换文本，不进行下载、iframe 创建、脚本授权或 RPC 注册；后续格式化消费者须保留现有前端安全／授权语义。尤其不能把实际格式化函数输出正确等同于组件在真实 iframe 内可交互，或证明 HTML 处理峰值已受控。

## HTML 渲染依赖与阶段预算（计划 81）

renderAssistantContent 的显式路径同时要求 regexEnvironment 与 renderEnvironment。renderEnvironment 必须包含经过验证的 messageDomId（原 DOM ID 规则字符范围、最多 120 单位）和同步 renderFrame(source,{autorun,messageDomId})。帧回调应由实际运行时提供，负责授权资料及注册生命周期，不能用空占位符作为正式产品实现。CSS 无须伪造 msg，显式渲染不读取旧 conv／character。

maxInputCodeUnits 默认 2 Mi，maxHtmlCodeUnits 默认 8 Mi（均最高 64 Mi）；maxSegments 默认 256／最高 10000，maxStyleSteps 默认 10000／最高 100000。每次渲染新建预算；HTML 分段、CSS 选择器、style 聚合与最终输出在追加前拒绝超限，第三方解析／净化与回调返回后校验。DOMPurify 仍净化帧回调输出，异常不隐式调用旧 renderFrontendFramePlaceholder。

阶段输出检查不能控制 Marked、DOMParser、DOMPurify 内部的临时内存或组件运行时分配。renderFrame 的副作用及失败时清理亦属于后续宿主生命周期工作，本接口没有替代该责任。旧调用不启用这些预算，正式记录窗口也尚未启用。

## 运行时脚本来源与选择（计划 82）

view.readFrontendScripts(context,options) 使用消息显示角色的私有句柄。共用 visitRecordCharacterScripts 执行同一来源／去重顺序，回调得到去重后的原索引，disabled 和数组条目仍占索引；runtime 在过滤后读取 type 和正文，标签组件读取保持原接口。两类消费者都不读取未知卡片字段。

scalarTextWindows 是拥有操作租约的异步生成器，预先检查标量 JSON 字节预算，输出最大 4096 单位解码窗口，关闭／取消／跨快照按快照规则拒绝。调用者必须消耗完或 return，不能挂起生成器后释放快照。数字等标量采用 String(value || '')；非标对象正文由有界字段读取处理。

frontend-script-summary 统计 trim 后长度与 UTF-8 字节数、以短尾窗口匹配宿主标记，保留最多单脚本预算（另至少 2400 字节以判断小于 800 字符的导入器）的文本。默认 runtime 上限 3 MiB／8 MiB／32 条，可明确配置且受验证范围限制；sourceScanBytes 与 fingerprintBytes 分别计量序列化输入读取。超出 runtime 限制按原原因列入 skipped；读预算不足则抛错。返回结果尚未自动注册帧或授予能力。

## 帧条目准备与旧 RPC 隔离（计划 83）

readFrontendIdentity 从所属行的私有句柄读取原始 ID 与位置；readFrontendUrls 使用消息显示角色，只加载已启用卡片规则的首个非 null replacement 别名，要求同步真实提取器。它与消息正则执行规则读取语义不同，不能合用过滤后的 rules。两者具备读取预算、取消和视图生命周期检查。

prepareRecordFrontendFrameFactory 返回身份和未注册条目工厂，脚本清单分块转义保持原 JSON.stringify 字节语义，UTF-16 代理对不会在转义窗口中被拆坏。L3 配置在准备时捕获，条目各自得到 URL 对象；资源回调在工厂创建时捕获。旧入口也调用同一个条目／占位 HTML 构建器，但仍自行注册到原 registry。

记录条目不能交给旧 RPC；recordIdentity 触发 RECORD_RUNTIME_REQUIRED。只有实际记录宿主实现授权、MVU、RPC、注册／卸载与失败清理之后才可启用，不允许用空上下文掩盖缺失依赖。该工厂不是完整运行时。

## 历史 MVU 读取边界（计划 85）

view.readMvuSnapshots(row,{indices,normalizeData,applyContent,...}) 只接受本 view 的消息行，以其私有会话归属读取；返回 revision／conversationKey 和按原始消息位置排序的 states。实际页面使用 prepareRecordMvuSnapshots，绑定原纯 MVU 解释器。调用者传入的 indices／options 在首次 await 前捕获，修改投影或请求对象不能改变读者身份和范围。

要求持久状态已经具有 version=1、对象 initial 和 current。没有准备完成的 MVU 必须交后续初始化事务处理，不能返回伪造空变量。历史重放从 initial 开始，只消费 assistant 的当前 swipe／content，再按原规则应用各角色的手动覆盖；非法或过大的记录显式失败。当前实现一次查询从头重放，尚无跨调用检查点缓存；未来缓存必须包含固定修订、会话及原始位置，不能混用新版状态。

输入与结果计量独立；单状态和总输出的 JSON 文本以小块计量，选中状态完成计量后解码成独立副本。旧 applyMvuContent 内部可能先扩张再返回，当前限制不能保证其内部峰值或单次正则时限。RPC 尚须实现旧消息 ID／messageId／索引定位规则及授权，不能把本接口的 raw index 简化为所有 RPC 的 messageRef。

## 前端消息查询与变量身份（计划 86）

readRecordFrontendRpcMessages(view,row,query,options) 绑定实际 MVU 解释器，调用 view.readFrontendMessages，返回 messages 与 revision／conversationKey／计量信息。消息行只用于确定私有快照中的会话归属；用户可变 metadata 不用于定位。query 必须在首次 await 前捕获，之后持有同一 view 至所有字段与变量读取完成。

兼容点包括：过滤 system 后的数组范围／before／after、末尾 1–200 条、返回结果内缺 ID 时的局部编号、原始 mesid、数字 ID 作为变量索引、重复 ID 与索引字符串的最早匹配。当前变量回退通过 readMvuSnapshots(includeCurrent:true) 按需读取并计量；普通历史查询不读取 current 正文。固定快照中的 MVU 必须已准备，不能在查询里调用旧初始化器或伪造空变量。

查询会扫描有界的全历史身份字段，然后只读选中正文；历史变量解释可能仍需读取目标之前的 assistant 内容，这是业务依赖而非无关读取。当前尚无查询元数据或历史变量跨调用缓存，大历史的 RPC 延迟需要在正式接线时验证。完整输出经流式 JSON 计量和解码，重复变量对象不共享可变引用。

## 帧身份与变量读取生命周期（计划 87）

帧 identity 为 readFrontendIdentity 签发的不可变对象，私有 WeakMap 保存会话键、原始位置和完整存档 head。resolveFrontendIdentity 不信任外部可写投影或复制后的对象；同一 head 可在新 view 恢复，head 变化则 RECORD_STALE_VIEW。恢复的消息行不自动读取 content／cot，仍可供现有按需消费者使用。该规则目前按整个存档版本失效，正式帧生命周期必须在持久更改后刷新／重新签发，不能绕过检查仅凭相同 message ID 重用。

readRecordFrontendRpcVariables 把身份恢复与变量读取置于同一 view 操作中，防止中间释放租约；请求引用及嵌套 MVU 预算立即捕获。默认变量定位保留旧 getFrontendRpcMessage／getFrontendRpcVariableData 的组合语义，因而与帧精确源位置可能不同（例如 DOM ID 碰撞）。未来写操作应使用独立的当前 assistant 身份校验，不能直接把只读变量定位结果作为写入目标。

局部 stLocalVars 通过有界字段枚举后按键读取；保留键及已有 MVU 键的正文不读。结果流式计量后形成独立对象，禁止依赖旧 state 或读取时初始化 MVU。此接口不负责调用方授权，也没有挂入旧全局 registry／dispatcher。

## 只读 RPC 组合与授权边界（计划 88）

handleRecordFrontendReadRpc(view,entry,request,options) 使用真实 assertFrontendRpcCapability，在任何记录访问前拒绝缺权限／停止帧；等待结果后再次核对原 token、身份与能力。view.readFrontendRpc 内部恢复身份并串行完成所需读者，整个期间禁止释放 view。入口返回协议值；view 的原始结果另带 revision／conversationKey／outputBytes，仅供宿主诊断。

getContext 使用固定会话的当前 character 投影，与历史消息显示角色不同；默认仅 name。getCharacter 返回 name／avatar／description；大型字段仅在明确请求该方法时读取。主题来自当前 DOM，不从旧全局 state 取值。最后消息 ID／索引复用消息身份筛选，省略正文和 MVU。输出统一经有界流式 JSON，getContext 的包装与角色名也纳入最终预算。

调用方仍必须验证事件来源、registry 身份和 manifest 授权，并取得适合的当前快照；该函数不自动注册帧或把 capabilities 对象视作持久授权凭据。当前支持八个只读方法；宏／格式化、事件与写入需要继续实现并接入。缺失方法拒绝，不把旧完整 conv 伪装成记录投影。

## substituteMacros 的两种会话来源（计划 89）

旧 substituteFrontendMacros 调用 replacePlaceholders 时没有传 conv，因此使用活动会话；随后显式读取帧消息变量执行第二轮 MVU。记录入口从同一 snapshot.root.activeConvId 获取活动会话句柄，允许活动会话不存在；共用 readRecordDisplayMacros 支持无会话时仅取设置和默认值。帧上下文只读角色名，历史变量来自原帧身份，不能用活动会话或当前状态替代。

实际解释器先做一次 ST／随机展开，保存文本，再根据活动会话 current 的真实条件分支收集世界书名字并完成第一轮 MVU；第二轮传帧变量且明确无世界书会话。prepareWorldInfoLookup 的闭包仅在同一 view 操作期间使用，不能泄漏到租约释放之后。输入、阶段输出和完整 JSON 回复分别有界；继续保留现有解释器自身模板兼容／回退规则。

该方法仍为只读，不持久化 ST 变量变更，也不初始化缺失 MVU。已加入旧能力映射 macros.substitute 的读取前后检查；完整 registry／来源窗口／manifest 授权与挂载尚未接线。
