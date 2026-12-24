# luci-app-pcat-modem

面向 OpenWrt / ImmortalWrt（含 25.12 `apk` 架构）及移远 5G 模组（实测适配 **Quectel RM520N-GL**）的 LuCI 5G 模组综合管理与 eSIM（`lpac`）插件。

在 LuCI 后台菜单位于：**服务 → 5G 模组与 eSIM**（`admin/services/pcatmodem`）。

---

## 功能总览

### 1. 顶部常驻状态栏与快捷控制
- 实时显示模组工作模式（正常模式 `CFUN=1` / 飞行模式 `CFUN=4` / 最小功能 `CFUN=0`）、5G 开关状态（`nr5g_disable_mode`）、当前注册运营商及 AT 串口路径。
- 当检测到 `nr5g_disable_mode != 0`（例如固件恢复出厂后变为 `1` 禁用 5G SA）时，自动弹出醒目红色告警横幅并提供 **一键启用 5G** 按钮。
- 提供 **开启/关闭飞行模式**、**重启射频（`CFUN=4 → 1`）** 与 **刷新状态** 快捷操作。

### 2. eSIM 卡管理（基于 `lpac`）
- 支持切换 `AT`（推荐，与 `quectel-cm` 不冲突）、`QMI (uqmi)`、`MBIM` 三种 APDU 通道，可自定义 AT 与 QMI 设备节点。
- 查看 eUICC 芯片 EID、剩余非易失存储空间及默认 SM-DP+ 地址。
- 配置文件（Profile）管理：启用、停用、修改别名（Nickname）、删除，以及通过激活码（`LPA:1$...`）+ 可选确认码在线下载新配置文件。

### 3. Modem 信息
- 通过单次聚合后端调用，展示型号/固件版本（`ATI`）、IMEI（`AT+CGSN`）、ICCID（`AT+QCCID`）、IMSI（`AT+CIMI`）、当前运营商（`AT+COPS?`）、信号强度（`AT+CSQ` 含 dBm 换算）、工作模式（`AT+CFUN?`）、5G 开关状态、驻留小区及 PDP IP 地址（`AT+CGPADDR`）。

### 4. 小区信息与锁定 / 解锁小区
- **主服务小区解析（`AT+QENG="servingcell"`）**：完整支持 **LTE**、**5G NR SA**、**5G EN-DC（LTE 锚点 + NR5G-NSA）** 与 **WCDMA**，结构化呈现频段（Band）、带宽、EARFCN / NR-ARFCN、PCI、Cell ID（含 LTE eNB ID 拆解）、TAC、子载波间隔（SCS）以及带强弱色标的 RSRP / RSRQ / SINR / RSSI。
- **载波聚合与邻区列表**：解析 `AT+QCAINFO`（PCC/SCC）与 `AT+QENG="neighbourcell"`（同频/异频邻区）。
- **一键填入与锁定 / 解锁（`AT+QNWLOCK`）**：
  - 主小区和邻区均支持一键填入锁定表单（5G 自动将 `QENG` 的 SCS 枚举 `0/1/2/3` 换算为 `QNWLOCK` 所需的 `15/30/60/120 kHz`）。
  - 4G LTE 锁定：`AT+QNWLOCK="common/4g",1,<EARFCN>,<PCI>` / 解锁：`AT+QNWLOCK="common/4g",0`。
  - 5G NR SA 锁定：`AT+QNWLOCK="common/5g",<PCI>,<NR-ARFCN>,<SCS_kHz>,<Band>` / 解锁：`AT+QNWLOCK="common/5g",0`（自动兼容未锁定时 RM520N 返回 `+CME ERROR: 904`）。
  - 支持 `save_ctrl` 控制重启是否保留锁定（默认临时锁定，防止锁错死塔失联），并支持锁定/解锁后自动重启射频立即生效。

### 5. 异步搜网与选网（防 LuCI 超时）
- **后台异步执行 + 前端轮询**：`AT+COPS=?` 全频段搜网通常耗时 40–120 秒（协议上限 180 秒），远超 uhttpd / rpcd 超时时间。本插件通过完全脱离的后台任务与 `/tmp/pcat-modem-jobs/` 状态文件实现 **0 秒发起响应 + 每 2 秒轮询进度**，支持中途取消且切换页签不中断。
- **RM520N 活跃数据连接兼容**：针对 RM520N 在 PS 附着且 `quectel-cm` 运行时执行 `AT+COPS=?` 报 `+CME ERROR: 3` 的问题，搜网前自动 `SIGSTOP` 暂停 `quectel-cm` 并下发 `AT+CGATT=0`，搜网完成或取消后自动 `AT+CGATT=1` + `SIGCONT` 恢复联网。
- **手动加入与自动搜网**：
  - 搜网结果表格展示运营商状态（当前/可用/禁用）、长名/简称、PLMN 代码与接入制式（AcT），每条记录均带 **加入此网络** 按钮（异步下发 `AT+COPS=1,2,"<PLMN>",<AcT>`，5G SA 按手册自动映射 `AcT=12`）。
  - 页面底部提供 **自动搜网（`AT+COPS=0`）** 按钮，恢复自动选网。

### 6. IMEI 修改与多 IMEI 备注管理
- **文本持久化存储**：保存于 `/etc/pcat-modem-imeis.txt`（已加入 `conffiles`，刷机保留配置时自动保留），每行格式严格为 `IMEI码:备注`。
- **首次使用自动备份**：首次打开页面时自动读取模组当前 IMEI 并保存为 `<当前IMEI>:默认IMEI`。
- **校验与写入**：
  - 实时校验 15 位纯数字与 Luhn 校验位，支持输入 14 位自动补齐第 15 位校验码、基于当前 TAC 随机生成合法 IMEI。
  - 支持增删记录、修改备注及一键写入模组（自动切换 `AT+CFUN=4` → 执行 `AT+EGMR=1,7,"<IMEI>"` → 可选执行 `AT+CFUN=1,1` 重启模组使其生效）。

> **合规提示**：修改 IMEI 功能仅限用于合法的设备维修、恢复原始丢失 IMEI 或授权测试场景，请遵守当地无线电与通信法规。

### 7. 模组设置、飞行模式、5G 防护与全球全频段
- **飞行模式与射频控制**：支持正常模式（`AT+CFUN=1`）、飞行模式（`AT+CFUN=4`）、重启射频（`CFUN=4 → 1`）与重启模组（`AT+CFUN=1,1`）。
- **恢复出厂防禁 5G（`nr5g_disable_mode`）**：
  - 移远 RM520N 执行固件内恢复出厂设置（`AT+QCFG="ResetFactory"`）后，`nr5g_disable_mode` 可能被重置为 `1`（禁用 5G SA），导致无法连接 5G。
  - 除界面手动切换 `0 / 1 / 2` 与一键恢复外，插件内置开机守护脚本 `/etc/init.d/pcat-modem`（受 UCI `auto_enable_5g` 控制，默认开启），每次开机异步查询，**仅在检测到非 `0` 时才自动恢复为 `0`**，避免正常启动时重复写入模组 NVM。
- **全球全频段管理**：配置 `mode_pref`、`nr5g_band`（5G SA）、`nsa_nr5g_band`（5G NSA）及 `lte_band`（4G LTE），提供 **一键解锁全球全频段（含启用 5G）** 与 **AT 指令调试控制台**。

### 8. 短信箱
- 支持收件箱列表查看（自动解码 UCS2 中文短信）、发送 GSM 短信与按索引删除短信。

---

## 目录结构

```text
luci-app-pcat-modem/
├── Makefile                                              # OpenWrt / ImmortalWrt 打包定义（v1.1.0）
├── README.md                                             # 项目说明文档
├── src/
│   ├── Makefile                                          # pcat-at 编译规则
│   └── pcat-at.c                                         # 轻量串口 AT 收发工具（/usr/bin/pcat-at）
├── htdocs/luci-static/resources/view/pcatmodem/
│   └── modem.js                                          # LuCI 前端视图（顶部状态栏 + 7 个功能页签）
└── root/
    ├── etc/
    │   ├── config/pcat_modem                             # UCI 默认配置
    │   └── init.d/pcat-modem                             # 开机 5G 状态自检守护脚本
    └── usr/
        ├── libexec/pcat-modem-ctl                        # 后端总控脚本（flock 串口锁 + jshn JSON 输出 + 异步任务）
        └── share/
            ├── luci/menu.d/luci-app-pcat-modem.json      # LuCI 菜单注册
            └── rpcd/acl.d/luci-app-pcat-modem.json       # RPCD 权限声明
```

---

## 配置文件说明

### `/etc/config/pcat_modem`
```uci
config pcat_modem 'main'
	option at_device '/dev/ttyUSB2'
	option qmi_device '/dev/cdc-wdm0'
	option lpac_apdu 'at'
	option auto_enable_5g '1'
```

- `at_device`：AT 通信串口，默认 `/dev/ttyUSB2`（在 Photonicat 系统中 `pcat-manager-web` 常驻占用 `/dev/ttyUSB3`，使用 `/dev/ttyUSB2` 可避免串口抢占冲突）。若配置节点不存在，后端会自动在 `/dev/ttyUSB2`、`/dev/ttyUSB3`、`/dev/ttyUSB1` 中回退探测。
- `qmi_device`：QMI / MBIM 控制设备节点，默认 `/dev/cdc-wdm0`。
- `lpac_apdu`：eSIM APDU 驱动模式（`at` / `uqmi` / `mbim`）。
- `auto_enable_5g`：开机是否自动检测并恢复 `nr5g_disable_mode=0`（`1` 开启，`0` 关闭）。

### `/etc/pcat-modem-imeis.txt`
纯文本多 IMEI 备注文件，每行一条：
```text
868371050045406:默认IMEI
356938035643809:备用设备1
```

---

## 编译与安装（ImmortalWrt 25.12 `apk`）

### 1. 在源码树中单独编译 APK
将本目录放入 `package/custom/luci-app-pcat-modem`，在 ImmortalWrt 根目录执行：

```bash
make package/custom/luci-app-pcat-modem/clean
make package/custom/luci-app-pcat-modem/compile V=s
```

编译完成后，APK 产物位于：
```text
bin/packages/<arch>/base/luci-app-pcat-modem-1.1.0-r1.apk
```

### 2. 在路由器上安装 / 升级
将 `.apk` 上传至路由器 `/tmp/` 后执行：

```sh
apk add --allow-untrusted --no-network --force-overwrite /tmp/luci-app-pcat-modem-1.1.0-r1.apk
rm -rf /tmp/luci-indexcache* /tmp/luci-modulecache/*
/etc/init.d/rpcd restart
/etc/init.d/uhttpd restart
```

---

## 常用命令行调试参考

后端脚本 `/usr/libexec/pcat-modem-ctl` 支持直接在 SSH 中调用排查：

```sh
# 实时状态栏快照（CFUN / 5G开关 / 运营商）
/usr/libexec/pcat-modem-ctl status_bar

# 查询当前小区、邻区与锁小区状态
/usr/libexec/pcat-modem-ctl cell_info

# 异步搜寻运营商网络与轮询状态
/usr/libexec/pcat-modem-ctl cops_scan_start
/usr/libexec/pcat-modem-ctl cops_scan_status
/usr/libexec/pcat-modem-ctl cops_scan_stop

# 异步自动选网（AT+COPS=0）
/usr/libexec/pcat-modem-ctl cops_select_start auto
/usr/libexec/pcat-modem-ctl cops_select_status

# 飞行模式 / 正常模式切换
/usr/libexec/pcat-modem-ctl cfun_set 4
/usr/libexec/pcat-modem-ctl cfun_set 1

# 恢复启用 5G（nr5g_disable_mode=0）
/usr/libexec/pcat-modem-ctl nr5g_set 0

# 查看当前 IMEI 及已保存列表
/usr/libexec/pcat-modem-ctl imei_list
```

---

## 许可证

GPL-2.0-only
