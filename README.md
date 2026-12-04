# 乡镇金融服务点 IPv6 首跳防护核验

分散服务点用这个命令行工具核对已经收录的 IPv6 路由器通告、邻居和采集端运行摘要。它根据交换口、登记设备与网段政策检查观察归属，计算默认路由、在链前缀及登记邻居的当前依据。需要处置的明确异常、待补资料和无采集覆盖分别显示。

工具不会发起网络访问，也不会配置路由器或生成报文。输入由受信采集人或上游受控系统写入，采集人和操作员标签由本地文件及账号访问权限保障。示例只用文档专用 IPv6 地址、合成证据与独立临时库。状态是对证据的判断，不能证明终端实际完成业务连接。

## 使用

运行环境为 Node.js 22.23.4，无第三方应用依赖。使用 `node --disable-warning=ExperimentalWarning bin/townlink.mjs --help` 查询命令。每次办理从标准输入接受一个 UTF-8 JSON 对象。命令前可用 `--db` 指定 SQLite 路径，`--at` 提供受控办理时间，默认使用系统时间。所有时间使用带毫秒的 UTC。

入口 `npm test` 运行业务测试，`npm run build` 检查源文件语法，`npm run acceptance` 用独立 CLI 进程从建库跑到登记证据、异常处置、恢复、历史复查和日志重放，`npm run handover` 用独立 CLI 进程按“正常交班 + 采集断档补核”脚本核对端口×类型覆盖、恢复闸门、采集端交接与历史查询。示例 JSON 的结构由 `examples/lab.mjs` 展示，断档补核场景由 `examples/handover.mjs` 展示。

## 登记与来件

- `initial` 接收 `id`、`activeFrom`、`sites`。场站含 `id` 和 `segments`。每个网段有 `id`、`requireDefault`、`heartbeatSeconds` 及 `prefixes`、`routers`、`neighbors`、`collectors`。前缀声明 `cidr`、`autonomous`、`required`，路由器登记 `id`、`port`、链路本地 `address`、`mac`、`default` 与允许通告的 `prefixes`。登记邻居含 `id`、`port`、`address`、`mac` 和 `required`；采集端含 `id`、`ports`、`kinds`、`maxAgeSeconds`。
- `capture` 接收 `id`、站点/网段二元组 `scope` 及 `entries`。每项除了 `id`、`collector`、`port`、`kind`、`capturedAt`，还提供 `body`。通告 `advertisement` 的属性为 `source`、`mac`、`hopLimit`、`routerSeconds`、`preference`、`prefixes`。每个前缀注明 `prefix`、`validSeconds`、`preferredSeconds`、`autonomous` 和 `onLink`。邻居 `neighbor` 含 `address`、`mac`、`state`（present 或 gone）。心跳 `heartbeat` 含 `healthy` 和采集端记录的 `sequence`。
- 只在来件中逐条核对采集端的端口、站点与类别权限。批次中出现无法授权或重复编号的条目时，会整体拒收。格式与来源符合归档合同但违反现行首跳政策的观察，仍保留为异常证据。相同输入反复提交不会追加历史。同批中可收录在不同政策期采集的观察，各自按实际采集生效时刻归档。

## 核验与处置

- `status` 根据 `scope` 核验网段，`region` 汇总场站或全域。可提供 `reference` 和 `knownAt`，区分采集时刻与系统何时知道。默认只使用参考时间已经收到的证据。需有当前健康心跳、获准的默认路由、必需前缀和对应邻居才能报告 ready。明确异常为 blocked，采集条件无法确认时为 unobserved，仍缺必要运行证据时为 incomplete。路由器零有效期仅撤回该默认路由；有单独期限的前缀到期前仍可保留。前缀优选和可用期分开。对同一目标在同刻互相矛盾的采集，保留冲突并等待更新，不能按入库先后选一个。
- `timeline` 使用 `scope`、`start`、`end` 查询历史。它按当时已经收录的材料与各期限变化划分状态。`horizon` 查询已知观察能支持网段到什么时间，`district-horizon` 对各网段按最早缺口排序。两者以当前无更多来件为假设，使用 `end` 和可选 `start`。已批准的政策生效后需要新证据，预估不会自动为新政策担保。
- `inventory` 查场站登记清单，`ports` 查某个交换口的设备许可、采集端和运行状态。`observation` 按 `id` 查一条证据。`evidence` 按 `scope`、`from`、`to` 查询采集时间区间，可按 `kind`、`policy` 或 `collector` 筛选。分页沿用响应中的 `reference` 并把 `next` 传为 `after`。`reasoning` 给出当前或历史状态实际引用了哪些来件和所承担的用途。
- `proposal` 使用 `id`、`operator`、`expectedPolicy` 与完整 `candidate` 预览政策影响。另一位操作员使用 `review`，提交 `id`、`operator`、`decision`（approve 或 reject）及预览 `digest`。政策不能追溯生效。影响被新来件改变时，旧批准不成立。预览仅用于比较，正式新政策需要重新取证。
- `incident` 使用 `id`、`scope`、异常的 `code`、`key`、`owner` 和 `operator` 登记实际发现。`incident-resolve` 使用 `id`、`operator`、`decision`（recovered 或 closed）与 `note`。确认恢复要求网段现行就绪并有登记以后采集的业务证据。closed 只记录办结理由。`proposal-status` 和 `incident-status` 按编号查询。
- `audit` 支持 `kind`、`after`、`limit` 与独立保存的 `anchor`。锚点包含 `sequence` 和 `digest`。`verify` 使用原始办理重放比对事件和物化数据，可带锚点检验日志是否被截短或改写。

## 端口×观察类型覆盖、交班与断档补核

旧的网段汇总只要收到任意一份当前健康心跳就把整个网段记作有覆盖，上联口心跳会掩盖终端接入口的断档。新增的覆盖子系统把“必需覆盖”登记到 `scope + port + kind`（`kind` 为 `advertisement`、`neighbor` 或 `heartbeat`），每个覆盖项可列多个来源分担同一端口；判定只统计该端口、该类型、在参考时刻已收录且未过计划新鲜期的证据，其他端口或其他类型的来件不能互相顶替。

- `coverage` 登记一版覆盖计划，请求含 `id`、`operator`、`activeFrom`、可选 `note` 与 `requirements`。每项要求 `id`、`scope`、`port`、`kind`、`sources`（采集端编号数组，可多个）、`maxAgeSeconds`。计划不能在办理时间之后生效；端口必须已在现行政策拓扑中登记，每个来源必须在政策采集端或已登记采集端中拥有该端口与类型的权限，同一计划内 `scope/port/kind` 不得重复。交班时再登记一版 `activeFrom` 更晚的计划即可切换分工，历史计划仍按 `reference`/`knownAt` 选择。
- `collector` 登记一个新采集端：`id`（采集端编号）、`operator`、`scope`、`activeFrom`、`ports`、`kinds`、`maxAgeSeconds`，可选 `note` 与 `takesOver`（`{collector, port?, kind?}` 交接来源）。登记后该采集端即可像政策内采集端一样通过 `capture` 的端口、站点与类别授权（政策授权先判定，未命中再查运营登记）；完全相同的重复登记返回 `duplicate:true` 且不追加日志，不同材料则作为新版本留痕。
- `collection-stop` 登记明确停止采集：`id`、`operator`、`scope`、`reason`，可选 `collector`（来源级停止）、`port`、`kind`、`stoppedAt`。只给 `scope+port+kind` 而不给 `collector` 表示整个覆盖项停止。停止是带生效时刻的办理记录，历史视图按参考时刻与已知时刻过滤。
- `coverage-status` 是覆盖核对视图，请求可给 `scope` 单网段、`site` 整场站或空对象汇总全域，并支持 `reference`、`knownAt`。每个覆盖项返回 `state`：
  - `covered`：至少一个未停止来源有当前可信证据（即使其他来源 stale/silent/stopped，即“该段仍有其他可信覆盖”）；
  - `backfill`：没有当前可信证据且并非全部来源已明确停止，即“应补观察”，并给出 `gapSince`（最后一份覆盖证据的新鲜期限）与关联待办；
  - `stopped`：覆盖项被整体停止，或其全部来源都有匹配的停止记录（“明确停止采集”）。
  每个来源给出 `fresh`/`stale`/`silent`/`stopped`、证据编号、最后采集时刻、有效截止与停止记录；视图还返回该端口/类型保留的既往异常 `anomalies`、按端口汇总的 `ports` 与各类计数。未登记覆盖计划时，按现行政策拓扑合成等价的端口×类型要求（路由器口通告、登记邻居口邻居、各采集口心跳）。`coverage-ports` 与增强后的 `ports`（新增 `coverage`、`coverageState`、`retainedAnomalies` 字段）提供单端口口径。
- `coverage-gap` 登记断档补核待办：`id`、`scope`、`port`、`kind`、`owner`、`operator`、`reason`，可选 `openedAt`。仅当该覆盖项在开启时刻确为 `backfill` 且同一槽位没有未结待办时受理，并快照 `gapSince`。`gap-resolve` 由 `owner` 办理，`decision` 为 `recovered` 或 `closed` 并带 `note`：`recovered` 要求该槽位在办理时刻重新 `covered`，并且存在 `captured > gapSince`、与缺口同 `scope/port/kind` 的实际观察（返回 `evidence`）；缺口之后其他端口或其他类型的新来件、以及仅有的心跳，都不能通过闸门。`closed` 只记录办结理由。`gap-status`（别名 `coverage-gap-status`）查待办与最终依据。
- `collector-status`（别名 `handover`、`collector-handover`）按采集端 `id` 查询，可选 `scope`、`reference`：返回登记版本与权限、政策内绑定、实际证据按类型/端口的计数与分页线索、当前覆盖计划中的分工状态，以及每条 `takesOver` 交接的 `historyOnly`（交接口生效前旧来源按端口×类型聚簇的时间段与证据编号）和 `overlap`（交接后旧来源仍来件的重叠时段）；`tookOver` 汇总它经声明、实际证据或覆盖计划接手的证据类别。旧时段仍可用 `evidence`（按 `collector`/`kind`/时间区间）与 `timeline` 复查。
- 异常不因断采消失：`capture` 中违反现行首跳政策的观察及其 `assessment.violations` 永久保留在事实表，`coverage-status`/`ports` 的 `retainedAnomalies` 从全部已收录违规事实按端口、代码与键保留最近一条；已登记的 `incident` 与 `incident-status` 也保持开启和原始证据。来源停止、证据过有效期或覆盖项转为 `backfill`/`stopped`，都不会把先前确定的异常改成未发生。
- 新增办理类型 `coverage`、`collector`、`collection-stop`、`coverage-gap`、`gap-resolve` 全部进入操作日志与 `audit`/`verify` 重放；`verify` 的物化比对覆盖 `coverage_plan`、`collector_reg`、`collection_stop` 三张新登记表。命令还提供 `coverage-register`、`cover-plan`、`collector-register`、`collector-stop`、`gap`、`coverage-gap-open`、`coverage-gap-resolve`、`coverage-view`、`coverages` 等别名，规范日志类型仍以上表为准。

`examples/handover.mjs` 即上述流程的可运行核对脚本：两个采集人分掌 `uplink` 与 `terminal`，开班三类观察齐备；终端口掉线后上联口心跳与通告交错到达，旧 `status` 的 `collection.kind` 仍是 `observed`，而 `coverage-status` 把终端邻居/心跳判为 `backfill`；越权办结与异口/异型来件被 `gap-resolve` 拒收；登记 `terminal-b` 并交接后，新计划允许多来源分担，缺口之后同口同型的 `tm-n-recovered` 才使恢复成立；`collector-status` 给出接手类型与 `tm-n-1`、`tm-n-bad` 等只剩历史的旧时段；终端口先前的 `neighbor_identity` 异常在停止采集百秒后仍由 `ports`、`coverage-status` 与 `incident-status` 保留。
