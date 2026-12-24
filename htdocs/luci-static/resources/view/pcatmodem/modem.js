'use strict';
'require view';
'require rpc';
'require ui';
'require uci';

var callExec = rpc.declare({
	object: 'file',
	method: 'exec',
	params: [ 'command', 'params' ]
});

function ctlRaw(args) {
	return callExec('/usr/libexec/pcat-modem-ctl', args).then(function(r) {
		return (r && r.stdout) || '';
	});
}

function ctlJson(args) {
	return ctlRaw(args).then(function(out) {
		try {
			return JSON.parse((out || '').trim());
		} catch (e) {
			return { ok: false, error: '返回解析失败', raw: out || '' };
		}
	});
}

function atCmd(cmd, timeout) {
	return ctlRaw([ 'at', cmd, String(timeout || 2500) ]);
}

function parseLpacNdjson(txt) {
	var lines = (txt || '').split(/\r?\n/);
	var lastLpa = null;
	for (var i = 0; i < lines.length; i++) {
		var l = lines[i].trim();
		if (l.charAt(0) !== '{') continue;
		try {
			var obj = JSON.parse(l);
			if (obj && obj.type === 'lpa') lastLpa = obj;
		} catch (e) {}
	}
	if (lastLpa) {
		lastLpa._raw = txt;
		return lastLpa;
	}
	return { raw: txt, _raw: txt };
}

function lpacCmd(args) {
	return ctlRaw(args).then(parseLpacNdjson);
}

function decodeHexUcs2(s) {
	if (!s || !/^[0-9A-Fa-f]{4,}$/.test(s) || (s.length % 4 !== 0)) return s;
	var out = '';
	for (var i = 0; i < s.length; i += 4) {
		out += String.fromCharCode(parseInt(s.substr(i, 4), 16));
	}
	return out;
}

// ---- Helpers: Badge, IMEI Luhn, COPS, QENG, QNWLOCK parsers ----

function badge(text, bg, color) {
	return E('span', {
		'style': 'display:inline-block;font-size:12px;font-weight:600;padding:2px 8px;border-radius:4px;background:' + bg + ';color:' + color + ';vertical-align:middle;'
	}, text);
}

function luhnCheckDigit(d14) {
	if (!/^\d{14}$/.test(d14)) return '';
	var sum = 0;
	for (var i = 0; i < 14; i++) {
		var n = parseInt(d14.charAt(i), 10);
		if (i % 2 === 1) {
			n *= 2;
			if (n > 9) n -= 9;
		}
		sum += n;
	}
	return String((10 - (sum % 10)) % 10);
}

function isValidLuhnImei(imei) {
	if (!/^\d{15}$/.test(imei)) return false;
	return luhnCheckDigit(imei.substr(0, 14)) === imei.charAt(14);
}

function generateRandomImei(prefix) {
	var base = (prefix && /^\d{8}$/.test(prefix)) ? prefix : '35693803';
	var d14 = base;
	while (d14.length < 14) {
		d14 += String(Math.floor(Math.random() * 10));
	}
	return d14 + luhnCheckDigit(d14);
}

function actLabel(act) {
	var map = {
		'0': 'GSM (2G)',
		'2': 'UTRAN (3G WCDMA)',
		'4': 'HSDPA (3G)',
		'5': 'HSUPA (3G)',
		'6': 'HSPA+ (3G)',
		'7': 'E-UTRAN (4G LTE)',
		'10': 'E-UTRAN (5GCN)',
		'11': 'NR (5G SA)',
		'12': 'NG-RAN (5G SA)',
		'13': 'EN-DC (5G NSA)'
	};
	return map[String(act)] || ('AcT ' + act);
}

function parseCopsCurrent(raw) {
	var m = (raw || '').match(/\+COPS:\s*(\d+)(?:,(\d+),"([^"]*)"(?:,(\d+))?)?/);
	if (!m) return null;
	var modeMap = { '0': '自动选网', '1': '手动选网', '2': '已注销', '4': '手动/自动回退' };
	return {
		mode: m[1],
		modeText: modeMap[m[1]] || ('模式 ' + m[1]),
		format: m[2] || '',
		oper: m[3] || '',
		act: m[4] || '',
		actText: m[4] ? actLabel(m[4]) : ''
	};
}

function parseCopsScanList(raw) {
	var list = [];
	var str = raw || '';
	var re = /\((\d+),"([^"]*)","([^"]*)","([^"]*)"(?:,(\d+))?\)/g;
	var m;
	while ((m = re.exec(str)) !== null) {
		var numeric = m[4] || '';
		if (!numeric) continue;
		list.push({
			stat: m[1],
			longName: m[2] || '-',
			shortName: m[3] || '-',
			numeric: numeric,
			act: m[5] !== undefined ? m[5] : ''
		});
	}
	return list;
}

function lteBwLabel(code) {
	var m = { '0': '1.4 MHz', '1': '3 MHz', '2': '5 MHz', '3': '10 MHz', '4': '15 MHz', '5': '20 MHz' };
	return m[String(code)] || String(code || '-');
}

function nrBwLabel(code) {
	var m = {
		'0': '5 MHz', '1': '10 MHz', '2': '15 MHz', '3': '20 MHz', '4': '25 MHz',
		'5': '30 MHz', '6': '40 MHz', '7': '50 MHz', '8': '60 MHz', '9': '70 MHz',
		'10': '80 MHz', '11': '90 MHz', '12': '100 MHz', '13': '200 MHz', '14': '400 MHz',
		'15': '35 MHz', '16': '45 MHz'
	};
	return m[String(code)] || String(code || '-');
}

function scsEnumToKhz(code) {
	var m = { '0': '15', '1': '30', '2': '60', '3': '120', '4': '240' };
	return m[String(code)] || '';
}

function stateLabel(s) {
	var m = {
		'NOCONN': '已驻留 (空闲 NOCONN)',
		'CONNECT': '已连接 (通信中 CONNECT)',
		'LIMSRV': '受限服务 (LIMSRV)',
		'SEARCH': '搜网中 (SEARCH)'
	};
	return m[s] || (s || '-');
}

function rsrpBadge(val) {
	var n = parseInt(val, 10);
	if (isNaN(n)) return E('span', {}, String(val || '-'));
	var bg = '#fee2e2', fg = '#991b1b', desc = '极弱';
	if (n >= -85) { bg = '#dcfce7'; fg = '#166534'; desc = '极好'; }
	else if (n >= -95) { bg = '#dcfce7'; fg = '#166534'; desc = '良好'; }
	else if (n >= -105) { bg = '#fef9c3'; fg = '#854d0e'; desc = '一般'; }
	else if (n >= -115) { bg = '#ffedd5'; fg = '#9a3412'; desc = '较弱'; }
	return badge(n + ' dBm (' + desc + ')', bg, fg);
}

function splitCsvFields(line) {
	return line.replace(/^\+QENG:\s*/, '').split(',').map(function(x) {
		return x.trim().replace(/^"|"$/g, '');
	});
}

function parseServingCell(raw) {
	var lines = (raw || '').split(/\r?\n/).map(function(l) { return l.trim(); }).filter(function(l) {
		return l.indexOf('+QENG:') === 0;
	});
	var result = { state: '', cells: [] };
	for (var i = 0; i < lines.length; i++) {
		var f = splitCsvFields(lines[i]);
		if (f[0] === 'servingcell') {
			result.state = f[1] || '';
			var rat = f[2] || '';
			if (rat === 'LTE') {
				var lteSinrRaw = parseInt(f[16], 10);
				var lteSinrDb = isNaN(lteSinrRaw) ? f[16] : ((0.2 * lteSinrRaw * 10 - 20).toFixed(1) + ' dB (原值 ' + lteSinrRaw + ')');
				result.cells.push({
					type: 'LTE',
					duplex: f[3],
					mcc: f[4], mnc: f[5],
					cellId: f[6], pci: f[7], earfcn: f[8], band: f[9],
					ulBw: lteBwLabel(f[10]), dlBw: lteBwLabel(f[11]),
					tac: f[12], rsrp: f[13], rsrq: f[14], rssi: f[15],
					sinr: lteSinrDb, cqi: f[17]
				});
			} else if (rat === 'NR5G-SA') {
				var scsKhz = scsEnumToKhz(f[15]);
				result.cells.push({
					type: 'NR5G-SA',
					duplex: f[3],
					mcc: f[4], mnc: f[5],
					cellId: f[6], pci: f[7], tac: f[8],
					arfcn: f[9], band: f[10], dlBw: nrBwLabel(f[11]),
					rsrp: f[12], rsrq: f[13], sinr: f[14] ? (f[14] + ' dB') : '-',
					scsEnum: f[15], scsKhz: scsKhz
				});
			} else if (rat === 'WCDMA') {
				result.cells.push({
					type: 'WCDMA',
					mcc: f[3], mnc: f[4], lac: f[5], cellId: f[6],
					uarfcn: f[7], psc: f[8], rscp: f[10], ecio: f[11]
				});
			}
		} else if (f[0] === 'LTE') {
			var sinrRaw2 = parseInt(f[14], 10);
			var sinrDb2 = isNaN(sinrRaw2) ? f[14] : ((0.2 * sinrRaw2 * 10 - 20).toFixed(1) + ' dB (原值 ' + sinrRaw2 + ')');
			result.cells.push({
				type: 'LTE (EN-DC 锚点)',
				isLte: true,
				duplex: f[1],
				mcc: f[2], mnc: f[3],
				cellId: f[4], pci: f[5], earfcn: f[6], band: f[7],
				ulBw: lteBwLabel(f[8]), dlBw: lteBwLabel(f[9]),
				tac: f[10], rsrp: f[11], rsrq: f[12], rssi: f[13],
				sinr: sinrDb2, cqi: f[15]
			});
		} else if (f[0] === 'NR5G-NSA') {
			// Manual p.105: +QENG: "NR5G-NSA",<MCC>,<MNC>,<PCID>,<RSRP>,<SINR>,<RSRQ>,<ARFCN>,<band>,<NR_DL_bandwidth>,<scs>
			var nsaScs = scsEnumToKhz(f[10]);
			result.cells.push({
				type: 'NR5G-NSA',
				mcc: f[1], mnc: f[2], pci: f[3],
				rsrp: f[4], sinr: f[5] ? (f[5] + ' dB') : '-', rsrq: f[6],
				arfcn: f[7], band: f[8], dlBw: nrBwLabel(f[9]),
				scsEnum: f[10], scsKhz: nsaScs
			});
		}
	}
	return result;
}

function parseNeighbourCells(raw) {
	var list = [];
	var lines = (raw || '').split(/\r?\n/);
	for (var i = 0; i < lines.length; i++) {
		var l = lines[i].trim();
		if (l.indexOf('+QENG:') !== 0) continue;
		var f = splitCsvFields(l);
		var kind = f[0] || '';
		var rat = f[1] || '';
		if (rat === 'LTE') {
			list.push({
				kind: kind.indexOf('intra') >= 0 ? '同频邻区 (Intra)' : (kind.indexOf('inter') >= 0 ? '异频邻区 (Inter)' : kind),
				rat: 'LTE',
				earfcn: f[2] || '-',
				pci: f[3] || '-',
				rsrq: f[4] || '-',
				rsrp: f[5] || '-',
				rssi: f[6] || '-',
				sinr: f[7] || '-'
			});
		} else if (rat === 'WCDMA') {
			list.push({
				kind: kind,
				rat: 'WCDMA',
				earfcn: f[2] || '-',
				pci: f[6] || f[4] || '-',
				rsrq: '-',
				rsrp: f[7] || f[5] || '-',
				rssi: '-',
				sinr: '-'
			});
		}
	}
	return list;
}

function parseQnwlock(raw, kind) {
	var re = new RegExp('\\+QNWLOCK:\\s*"' + kind + '",([^\\r\\n]+)');
	var m = (raw || '').match(re);
	if (!m) return { locked: false, summary: '未知', rawLine: '' };
	var val = m[1].trim();
	if (val === '0') return { locked: false, summary: '未锁定', rawLine: val };
	var parts = val.split(',').map(function(s) { return s.trim(); });
	if (kind === 'common/4g') {
		var cnt = parseInt(parts[0], 10) || 0;
		var pairs = [];
		for (var i = 1; i + 1 < parts.length; i += 2) {
			pairs.push('EARFCN=' + parts[i] + ', PCI=' + parts[i + 1]);
		}
		return { locked: cnt > 0, summary: cnt > 0 ? ('已锁定 (' + pairs.join(' ; ') + ')') : '未锁定', rawLine: val };
	} else {
		// common/5g: <pci>,<freq>,<scs>,<band>
		return {
			locked: true,
			summary: '已锁定 (PCI=' + (parts[0] || '-') + ', ARFCN=' + (parts[1] || '-') + ', SCS=' + (parts[2] || '-') + 'kHz, Band=n' + (parts[3] || '-') + ')',
			rawLine: val
		};
	}
}

function parseSaveCtrl(raw) {
	var m = (raw || '').match(/\+QNWLOCK:\s*"save_ctrl",\s*(\d),\s*(\d)/);
	if (!m) return { lte: false, nr: false, text: '0,0' };
	return { lte: m[1] === '1', nr: m[2] === '1', text: m[1] + ',' + m[2] };
}

function parseCsq(raw) {
	var m = (raw || '').match(/\+CSQ:\s*(\d+),(\d+)/);
	if (!m) return (raw || '').trim() || '-';
	var rssi = parseInt(m[1], 10);
	var dbm = (rssi >= 0 && rssi <= 31) ? (-113 + rssi * 2) + ' dBm' : '未知/无信号';
	return '+CSQ: ' + m[1] + ',' + m[2] + '  (' + dbm + ')';
}

function cleanAtValue(raw, prefix) {
	var lines = (raw || '').split(/\r?\n/).map(function(l) { return l.trim(); }).filter(function(l) {
		return l && l !== 'OK' && l.indexOf('AT') !== 0;
	});
	if (prefix) {
		for (var i = 0; i < lines.length; i++) {
			if (lines[i].indexOf(prefix) === 0) return lines[i];
		}
	}
	return lines.join('\n') || (raw || '').trim() || '-';
}

return view.extend({
	load: function() {
		return uci.load('pcat_modem');
	},

	render: function() {
		var activeTimers = [];
		function clearTimers() {
			while (activeTimers.length) {
				clearInterval(activeTimers.pop());
			}
		}

		var wrap = E('div', { 'class': 'cbi-map' }, [
			E('h2', {}, '5G 模组管理与 eSIM 卡')
		]);

		// Top 5G disabled warning banner (Feature E)
		var nr5gAlert = E('div', { 'style': 'display:none;margin-bottom:10px;padding:10px 14px;border-radius:6px;background:#fef2f2;border:1px solid #fca5a5;color:#991b1b;align-items:center;justify-content:space-between;flex-wrap:wrap;gap:8px;' });
		// Top persistent status & Flight Mode bar (Feature D & E)
		var statusBar = E('div', { 'style': 'margin-bottom:12px;padding:10px 14px;border-radius:6px;background:#f8fafc;border:1px solid #e2e8f0;display:flex;align-items:center;justify-content:space-between;flex-wrap:wrap;gap:8px;' }, [
			E('span', { 'style': 'color:#64748b;font-size:13px;' }, '正在读取模组实时状态...')
		]);

		var tabs = E('ul', { 'class': 'cbi-tabmenu' });
		var body = E('div', { 'class': 'cbi-section' });

		wrap.appendChild(nr5gAlert);
		wrap.appendChild(statusBar);
		wrap.appendChild(tabs);
		wrap.appendChild(body);

		var currentTab = 'esim';
		var tabRenderers = {};

		function setActive(name) {
			clearTimers();
			currentTab = name;
			Array.from(tabs.children).forEach(function(li) {
				li.className = (li.dataset.tab === name) ? 'cbi-tab' : 'cbi-tab-disabled';
			});
		}

		function showRebootCountdown(title, seconds) {
			var rem = seconds || 20;
			var msgEl = E('p', { 'class': 'spinning' }, '模组正在重启并重新枚举 USB 端口，请等待 ' + rem + ' 秒...');
			ui.showModal(title || '模组重启中', [ msgEl ]);
			return new Promise(function(resolve) {
				var iv = setInterval(function() {
					rem--;
					if (rem <= 0) {
						clearInterval(iv);
						ui.hideModal();
						resolve();
					} else {
						msgEl.textContent = '模组正在重启并重新枚举 USB 端口，请等待 ' + rem + ' 秒...';
					}
				}, 1000);
			});
		}

		function refreshStatusBar() {
			return ctlJson([ 'status_bar' ]).then(function(st) {
				statusBar.innerHTML = '';
				nr5gAlert.innerHTML = '';
				nr5gAlert.style.display = 'none';

				if (!st || !st.ok) {
					statusBar.appendChild(E('span', { 'style': 'color:#b91c1c;' }, '无法读取模组状态'));
					return st;
				}

				if (st.busy) {
					var busyText = st.scan_running ? '后台正在搜寻运营商网络 (AT+COPS=?)...' :
						(st.select_running ? '后台正在执行选网切换...' : '串口正忙...');
					statusBar.appendChild(E('div', { 'style': 'display:flex;align-items:center;gap:8px;flex-wrap:wrap;' }, [
						badge('任务执行中', '#dbeafe', '#1e40af'),
						E('span', { 'style': 'font-size:13px;' }, busyText),
						E('span', { 'style': 'color:#64748b;font-size:12px;' }, 'AT 端口: ' + (st.at_device || '-'))
					]));
					statusBar.appendChild(E('button', {
						'class': 'cbi-button cbi-button-neutral',
						'click': refreshStatusBar
					}, '刷新状态'));
					return st;
				}

				var cfun = String(st.cfun || '');
				var isAirplane = (cfun === '4');
				var isMin = (cfun === '0');
				var cfunBadge = isAirplane
					? badge('✈ 飞行模式 (CFUN=4)', '#ffedd5', '#9a3412')
					: (isMin ? badge('最小功能 (CFUN=0)', '#fee2e2', '#991b1b')
						: (cfun === '1' ? badge('● 正常模式 (CFUN=1)', '#dcfce7', '#166534')
							: badge('模式未知 (' + (cfun || '-') + ')', '#f1f5f9', '#475569')));

				var nr5g = String(st.nr5g_disable_mode !== undefined ? st.nr5g_disable_mode : '');
				var nr5gBadge;
				if (nr5g === '0') {
					nr5gBadge = badge('5G 已启用 (SA+NSA)', '#dcfce7', '#166534');
				} else if (nr5g === '1') {
					nr5gBadge = badge('⚠ 5G SA 已禁用 (=1)', '#fee2e2', '#991b1b');
				} else if (nr5g === '2') {
					nr5gBadge = badge('⚠ 5G NSA 已禁用 (=2)', '#fef9c3', '#854d0e');
				} else {
					nr5gBadge = badge('5G 状态: ' + (nr5g || '-'), '#f1f5f9', '#475569');
				}

				if (nr5g === '1' || nr5g === '2') {
					nr5gAlert.style.display = 'flex';
					nr5gAlert.appendChild(E('div', { 'style': 'font-size:13px;' }, [
						E('b', {}, '⚠️ 检测到 5G 处于受限状态：'),
						'当前 AT+QNWPREFCFG="nr5g_disable_mode" = ' + nr5g +
						(nr5g === '1' ? '（禁用 5G SA，固件点击恢复出厂后常被置为 1，会导致无法使用 5G）' : '（禁用 5G NSA）')
					]));
					nr5gAlert.appendChild(E('button', {
						'class': 'cbi-button cbi-button-apply',
						'click': function() {
							ctlJson([ 'nr5g_set', '0' ]).then(function(r) {
								if (r && r.ok) {
									ui.addNotification(null, E('p', '已执行 AT+QNWPREFCFG="nr5g_disable_mode",0，5G 已立即恢复启用。'), 'info');
								} else {
									ui.addNotification(null, E('pre', {}, (r && (r.error || r.raw)) || '操作失败'), 'error');
								}
								refreshStatusBar();
								if (currentTab === 'settings' && tabRenderers.settings) tabRenderers.settings();
							});
						}
					}, '一键启用 5G (设为 0)'));
				}

				var cops = parseCopsCurrent(st.cops || '');
				var operText = (cops && cops.oper) ? (cops.oper + (cops.actText ? ' · ' + cops.actText : '')) : (isAirplane ? '射频已关闭' : '未注网');

				var leftInfo = E('div', { 'style': 'display:flex;align-items:center;gap:8px;flex-wrap:wrap;' }, [
					cfunBadge,
					nr5gBadge,
					E('span', { 'style': 'font-size:13px;color:#334155;' }, '网络: ' + operText),
					E('span', { 'style': 'font-size:12px;color:#64748b;' }, 'AT: ' + (st.at_device || '-'))
				]);

				var toggleFlightBtn = E('button', {
					'class': 'cbi-button ' + (isAirplane || isMin ? 'cbi-button-apply' : 'cbi-button-neutral'),
					'click': function() {
						var target = (isAirplane || isMin) ? '1' : '4';
						var label = (target === '4') ? '正在开启飞行模式 (AT+CFUN=4)...' : '正在关闭飞行模式，恢复正常模式 (AT+CFUN=1)...';
						ui.showModal('切换工作模式', [ E('p', { 'class': 'spinning' }, label) ]);
						ctlJson([ 'cfun_set', target ]).then(function(r) {
							ui.hideModal();
							if (r && r.ok) {
								ui.addNotification(null, E('p', target === '4' ? '已进入飞行模式 (射频已关闭)。' : '已退出飞行模式，恢复正常模式。'), 'info');
							} else {
								ui.addNotification(null, E('pre', {}, (r && (r.error || r.raw)) || '切换失败'), 'error');
							}
							refreshStatusBar();
							if (tabRenderers[currentTab] && (currentTab === 'settings' || currentTab === 'cell' || currentTab === 'info')) {
								tabRenderers[currentTab]();
							}
						});
					}
				}, (isAirplane || isMin) ? '关闭飞行模式 (正常)' : '开启飞行模式');

				var rfResetBtn = E('button', {
					'class': 'cbi-button cbi-button-neutral',
					'click': function() {
						ui.showModal('重启射频', [ E('p', { 'class': 'spinning' }, '正在执行 AT+CFUN=4 → AT+CFUN=1 重启射频...') ]);
						ctlJson([ 'cfun_set', 'rf_reset' ]).then(function(r) {
							ui.hideModal();
							ui.addNotification(null, E('p', (r && r.ok) ? '射频已重启，模组正在重新注册网络。' : ('执行失败: ' + ((r && r.raw) || ''))), (r && r.ok) ? 'info' : 'error');
							refreshStatusBar();
						});
					}
				}, '重启射频');

				var refBtn = E('button', {
					'class': 'cbi-button cbi-button-action',
					'click': refreshStatusBar
				}, '刷新状态');

				var rightBtns = E('div', { 'style': 'display:flex;align-items:center;gap:6px;flex-wrap:wrap;' }, [
					toggleFlightBtn, rfResetBtn, refBtn
				]);

				statusBar.appendChild(leftInfo);
				statusBar.appendChild(rightBtns);
				return st;
			});
		}

		// ============================================================
		// Tab 1: eSIM 卡 (preserved)
		// ============================================================
		function renderEsim() {
			setActive('esim');
			body.innerHTML = '<p>正在读取 eSIM 卡 (lpac)...</p>';
			var curApdu = uci.get('pcat_modem', 'main', 'lpac_apdu') || 'at';
			var curAt = uci.get('pcat_modem', 'main', 'at_device') || '/dev/ttyUSB2';
			var curQmi = uci.get('pcat_modem', 'main', 'qmi_device') || '/dev/cdc-wdm0';

			Promise.all([
				lpacCmd([ 'lpac_info' ]),
				lpacCmd([ 'lpac_list' ])
			]).then(function(res) {
				var info = res[0] || {};
				var list = res[1] || {};
				var data = (info.payload && info.payload.data) || info.payload || {};
				var eid = data.eidValue || data.eid || '-';
				var info2 = data.EUICCInfo2 || data.euiccInfo2 || {};
				var ext = info2.extCardResource || {};
				var freeKb = ext.freeNonVolatileMemory ? Math.round(ext.freeNonVolatileMemory / 1024) + ' KB' : '-';
				var addrs = data.EuiccConfiguredAddresses || data.euiccConfiguredAddresses || {};
				var smdp = addrs.defaultDpAddress || '-';
				var profiles = Array.isArray(list.payload && list.payload.data) ? list.payload.data : (Array.isArray(list.payload) ? list.payload : []);

				var apduSel = E('select', { 'class': 'cbi-input-select' }, [
					E('option', { 'value': 'at', 'selected': curApdu === 'at' ? true : null }, 'AT (移远推荐，与 quectel-cm 不冲突)'),
					E('option', { 'value': 'uqmi', 'selected': curApdu === 'uqmi' ? true : null }, 'QMI (uqmi)'),
					E('option', { 'value': 'mbim', 'selected': curApdu === 'mbim' ? true : null }, 'MBIM')
				]);
				var atIn = E('input', { 'type': 'text', 'class': 'cbi-input-text', 'style': 'width:130px;margin-left:6px;', 'value': curAt });
				var qmiIn = E('input', { 'type': 'text', 'class': 'cbi-input-text', 'style': 'width:130px;margin-left:6px;', 'value': curQmi });
				var switchBtn = E('button', {
					'class': 'cbi-button cbi-button-action',
					'style': 'margin-left:6px;',
					'click': function() {
						callExec('/usr/libexec/pcat-modem-ctl', [ 'set_cfg', apduSel.value, atIn.value, qmiIn.value ]).then(function() {
							uci.set('pcat_modem', 'main', 'lpac_apdu', apduSel.value);
							uci.set('pcat_modem', 'main', 'at_device', atIn.value);
							uci.set('pcat_modem', 'main', 'qmi_device', qmiIn.value);
							refreshStatusBar();
							renderEsim();
						});
					}
				}, '切换端口并重读');

				body.innerHTML = '';
				body.appendChild(E('div', { 'style': 'margin-bottom:10px;display:flex;align-items:center;flex-wrap:wrap;gap:4px;' }, [
					E('b', {}, '通信端口：'), apduSel,
					E('span', { 'style': 'margin-left:6px;' }, 'AT:'), atIn,
					E('span', { 'style': 'margin-left:6px;' }, 'QMI:'), qmiIn,
					switchBtn,
					E('span', { 'style': 'font-size:12px;color:#64748b;margin-left:6px;' }, '(推荐 /dev/ttyUSB2，避免与 pcat-manager-web 占用 ttyUSB3 冲突)')
				]));

				body.appendChild(E('div', { 'style': 'margin:10px 0;padding:10px;background:#f8f9fa;border-radius:6px;' }, [
					E('div', {}, [ E('b', {}, 'EID: '), eid ]),
					E('div', { 'style': 'margin-top:4px;' }, '剩余空间: ' + freeKb + '  |  默认 SM-DP+: ' + smdp)
				]));

				body.appendChild(E('h3', {}, '配置文件 (' + profiles.length + ')'));
				if (profiles.length === 0 && (info._raw || list._raw)) {
					body.appendChild(E('pre', { 'style': 'background:#fff5f5;padding:8px;border-radius:6px;white-space:pre-wrap;' }, (info._raw || '') + '\n' + (list._raw || '')));
				}
				profiles.forEach(function(p) {
					var enabled = (p.profileState === 'enabled');
					var name = p.profileNickname || p.profileName || p.serviceProviderName || p.iccid;
					var card = E('div', { 'style': 'border:1px solid #ddd;border-radius:6px;padding:12px;margin-bottom:10px;display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;' }, [
						E('div', {}, [
							E('div', { 'style': 'font-weight:bold;font-size:14px;' }, [
								name + ' ',
								badge(enabled ? '已启用' : '未启用', enabled ? '#dcfce7' : '#f1f5f9', enabled ? '#166534' : '#475569')
							]),
							E('div', { 'style': 'color:#666;font-size:12px;' }, (p.serviceProviderName || '-') + ' · ' + (p.profileName || '-')),
							E('div', { 'style': 'color:#999;font-size:12px;' }, p.iccid || '')
						]),
						E('div', {}, [
							E('button', {
								'class': 'cbi-button ' + (enabled ? 'cbi-button-neutral' : 'cbi-button-apply'),
								'click': function() { lpacCmd([ enabled ? 'lpac_disable' : 'lpac_enable', p.iccid ]).then(renderEsim); }
							}, enabled ? '停用' : '启用'),
							E('button', {
								'class': 'cbi-button cbi-button-neutral',
								'style': 'margin-left:6px;',
								'click': function() {
									var nn = window.prompt('输入新名称:', name);
									if (nn !== null) lpacCmd([ 'lpac_nickname', p.iccid, nn ]).then(renderEsim);
								}
							}, '重命名'),
							!enabled ? E('button', {
								'class': 'cbi-button cbi-button-remove',
								'style': 'margin-left:6px;',
								'click': function() {
									if (window.confirm('确认删除配置文件 ' + p.iccid + '？')) lpacCmd([ 'lpac_delete', p.iccid ]).then(renderEsim);
								}
							}, '删除') : ''
						])
					]);
					body.appendChild(card);
				});

				var acInput = E('input', { 'type': 'text', 'class': 'cbi-input-text', 'style': 'width:100%;max-width:600px;', 'placeholder': 'LPA:1$smdp.example.com$MATCHING-ID' });
				var ccInput = E('input', { 'type': 'text', 'class': 'cbi-input-text', 'style': 'width:220px;margin-top:6px;', 'placeholder': '确认码 (可选)' });
				var dlBtn = E('button', {
					'class': 'cbi-button cbi-button-apply',
					'style': 'margin-left:8px;',
					'click': function() {
						if (!acInput.value) return;
						ui.showModal('正在下载 eSIM 配置文件', [ E('p', { 'class': 'spinning' }, '请保持路由器联网...') ]);
						lpacCmd([ 'lpac_download', acInput.value, ccInput.value || '' ]).then(function(r) {
							ui.hideModal();
							ui.addNotification(null, E('pre', {}, r._raw || JSON.stringify(r, null, 2)), 'info');
							renderEsim();
						});
					}
				}, '下载配置文件');

				body.appendChild(E('h3', { 'style': 'margin-top:16px;' }, '添加配置文件'));
				body.appendChild(E('div', {}, [ acInput, E('br'), ccInput, dlBtn ]));
			});
		}

		// ============================================================
		// Tab 2: Modem 信息
		// ============================================================
		function renderInfo() {
			setActive('info');
			body.innerHTML = '<p>正在查询 Modem 信息...</p>';
			ctlJson([ 'info_snapshot' ]).then(function(res) {
				body.innerHTML = '';
				if (!res || !res.ok) {
					body.appendChild(E('div', { 'style': 'padding:10px;background:#fef2f2;border-radius:6px;color:#991b1b;' }, (res && res.error) || '查询失败'));
					body.appendChild(E('button', { 'class': 'cbi-button cbi-button-action', 'style': 'margin-top:10px;', 'click': renderInfo }, '重试'));
					return;
				}
				var rows = [
					[ '型号 / 固件 (ATI)', cleanAtValue(res.ati) ],
					[ 'IMEI (AT+CGSN)', cleanAtValue(res.imei) ],
					[ 'ICCID (AT+QCCID)', cleanAtValue(res.iccid, '+QCCID:') ],
					[ 'IMSI (AT+CIMI)', cleanAtValue(res.imsi) ],
					[ '运营商 (AT+COPS?)', cleanAtValue(res.cops, '+COPS:') ],
					[ '信号强度 (AT+CSQ)', parseCsq(res.csq) ],
					[ '工作模式 (AT+CFUN?)', cleanAtValue(res.cfun, '+CFUN:') ],
					[ '5G 开关 (nr5g_disable_mode)', cleanAtValue(res.nr5g, '+QNWPREFCFG:') ],
					[ '驻留小区 (AT+QENG)', cleanAtValue(res.qeng, '+QENG:') ],
					[ 'PDP IP 地址 (AT+CGPADDR)', cleanAtValue(res.ip, '+CGPADDR:') ]
				];
				var tbl = E('table', { 'class': 'table' });
				rows.forEach(function(item) {
					tbl.appendChild(E('tr', { 'class': 'tr' }, [
						E('td', { 'class': 'td', 'style': 'width:210px;font-weight:bold;' }, item[0]),
						E('td', { 'class': 'td' }, E('pre', { 'style': 'margin:0;white-space:pre-wrap;font-family:monospace;' }, item[1]))
					]));
				});
				body.appendChild(tbl);
				body.appendChild(E('button', {
					'class': 'cbi-button cbi-button-action',
					'style': 'margin-top:10px;',
					'click': function() { refreshStatusBar(); renderInfo(); }
				}, '刷新信息'));
			});
		}

		// ============================================================
		// Tab 3: 小区信息与锁定小区 (Feature C)
		// ============================================================
		function renderCell() {
			setActive('cell');
			body.innerHTML = '<p>正在查询当前驻留小区、邻区与锁小区状态...</p>';
			ctlJson([ 'cell_info' ]).then(function(res) {
				body.innerHTML = '';
				if (!res || !res.ok) {
					body.appendChild(E('div', { 'style': 'padding:10px;background:#fef2f2;border-radius:6px;color:#991b1b;' }, (res && res.error) || '查询小区信息失败'));
					body.appendChild(E('button', { 'class': 'cbi-button cbi-button-action', 'style': 'margin-top:10px;', 'click': renderCell }, '重试'));
					return;
				}

				var serving = parseServingCell(res.servingcell);
				var neighbours = parseNeighbourCells(res.neighbourcell);
				var lk4 = parseQnwlock(res.lock4g, 'common/4g');
				var lk5 = parseQnwlock(res.lock5g, 'common/5g');
				var saveCtrl = parseSaveCtrl(res.save_ctrl);

				// Lock form inputs declared up front so "填入锁定" buttons can populate them
				var lteEarfcnIn = E('input', { 'type': 'text', 'class': 'cbi-input-text', 'style': 'width:150px;', 'placeholder': '例如 1475' });
				var ltePciIn = E('input', { 'type': 'text', 'class': 'cbi-input-text', 'style': 'width:120px;', 'placeholder': '0–503' });

				var nrPciIn = E('input', { 'type': 'text', 'class': 'cbi-input-text', 'style': 'width:120px;', 'placeholder': '0–1007' });
				var nrArfcnIn = E('input', { 'type': 'text', 'class': 'cbi-input-text', 'style': 'width:150px;', 'placeholder': '例如 627264' });
				var nrScsSel = E('select', { 'class': 'cbi-input-select', 'style': 'width:160px;' }, [
					E('option', { 'value': '30', 'selected': true }, '30 kHz (TDD 常用)'),
					E('option', { 'value': '15' }, '15 kHz (FDD 常用)'),
					E('option', { 'value': '60' }, '60 kHz'),
					E('option', { 'value': '120' }, '120 kHz')
				]);
				var nrBandIn = E('input', { 'type': 'text', 'class': 'cbi-input-text', 'style': 'width:110px;', 'placeholder': '如 78 / 41' });

				var saveChk = E('input', { 'type': 'checkbox', 'checked': (saveCtrl.lte || saveCtrl.nr) ? true : null });
				var rfBounceChk = E('input', { 'type': 'checkbox', 'checked': true });

				function fill4g(earfcn, pci) {
					lteEarfcnIn.value = String(earfcn || '');
					ltePciIn.value = String(pci || '');
					lteEarfcnIn.scrollIntoView({ behavior: 'smooth', block: 'center' });
					ui.addNotification(null, E('p', '已填入 4G 小区参数：EARFCN=' + earfcn + ', PCI=' + pci + '，请核对后点击“锁定 4G 小区”。'), 'info');
				}

				function fill5g(pci, arfcn, scsKhz, band) {
					nrPciIn.value = String(pci || '');
					nrArfcnIn.value = String(arfcn || '');
					if (scsKhz && [ '15', '30', '60', '120' ].indexOf(String(scsKhz)) >= 0) {
						nrScsSel.value = String(scsKhz);
					}
					nrBandIn.value = String(band || '');
					nrPciIn.scrollIntoView({ behavior: 'smooth', block: 'center' });
					ui.addNotification(null, E('p', '已填入 5G 小区参数：PCI=' + pci + ', ARFCN=' + arfcn + ', SCS=' + (scsKhz || nrScsSel.value) + 'kHz, Band=n' + band + '。'), 'info');
				}

				// Header + Refresh
				body.appendChild(E('div', { 'style': 'display:flex;justify-content:space-between;align-items:center;margin-bottom:8px;flex-wrap:wrap;gap:8px;' }, [
					E('h3', { 'style': 'margin:0;' }, '当前驻留主小区 (Serving Cell)'),
					E('button', { 'class': 'cbi-button cbi-button-action', 'click': function() { refreshStatusBar(); renderCell(); } }, '刷新小区信息')
				]));

				if (serving.cells.length === 0) {
					body.appendChild(E('div', { 'style': 'padding:10px;background:#fff7ed;border-radius:6px;margin-bottom:12px;' }, [
						E('b', {}, '当前未驻留小区 '),
						E('span', {}, '(' + stateLabel(serving.state) + ')'),
						E('pre', { 'style': 'margin:6px 0 0 0;white-space:pre-wrap;' }, (res.servingcell || '').trim())
					]));
				} else {
					serving.cells.forEach(function(c) {
						var isLte = (c.type === 'LTE' || c.isLte);
						var isNr = (c.type === 'NR5G-SA' || c.type === 'NR5G-NSA');
						var titleNodes = [
							badge(c.type + (c.duplex ? ' ' + c.duplex : ''), isNr ? '#dbeafe' : '#dcfce7', isNr ? '#1e40af' : '#166534'),
							E('span', { 'style': 'margin-left:8px;font-weight:bold;' }, stateLabel(serving.state)),
							E('span', { 'style': 'margin-left:10px;color:#64748b;font-size:12px;' }, 'PLMN: ' + (c.mcc || '-') + '-' + (c.mnc || '-'))
						];
						var fillBtn = '';
						if (isLte && /^\d+$/.test(c.earfcn) && /^\d+$/.test(c.pci)) {
							fillBtn = E('button', {
								'class': 'cbi-button cbi-button-action',
								'click': function() { fill4g(c.earfcn, c.pci); }
							}, '一键填入下方 4G 锁定');
						} else if (isNr && /^\d+$/.test(c.pci) && /^\d+$/.test(c.arfcn)) {
							fillBtn = E('button', {
								'class': 'cbi-button cbi-button-action',
								'click': function() { fill5g(c.pci, c.arfcn, c.scsKhz || '30', c.band); }
							}, '一键填入下方 5G 锁定');
						}

						var grid = E('table', { 'class': 'table', 'style': 'margin-top:8px;' });
						if (isLte) {
							var enbDec = '';
							if (c.cellId && /^[0-9A-Fa-f]+$/.test(c.cellId)) {
								var cidInt = parseInt(c.cellId, 16);
								enbDec = ' (eNB: ' + (cidInt >> 8) + ', Sector: ' + (cidInt & 0xFF) + ')';
							}
							grid.appendChild(E('tr', { 'class': 'tr' }, [
								E('td', { 'class': 'td' }, [ E('b', {}, '频段 Band: '), 'B' + (c.band || '-') ]),
								E('td', { 'class': 'td' }, [ E('b', {}, '频点 EARFCN: '), E('code', {}, c.earfcn || '-') ]),
								E('td', { 'class': 'td' }, [ E('b', {}, '物理小区 PCI: '), E('code', {}, c.pci || '-') ]),
								E('td', { 'class': 'td' }, [ E('b', {}, '带宽 UL/DL: '), (c.ulBw || '-') + ' / ' + (c.dlBw || '-') ])
							]));
							grid.appendChild(E('tr', { 'class': 'tr' }, [
								E('td', { 'class': 'td' }, [ E('b', {}, 'RSRP: '), rsrpBadge(c.rsrp) ]),
								E('td', { 'class': 'td' }, [ E('b', {}, 'RSRQ: '), (c.rsrq || '-') + ' dB' ]),
								E('td', { 'class': 'td' }, [ E('b', {}, 'SINR: '), c.sinr || '-' ]),
								E('td', { 'class': 'td' }, [ E('b', {}, 'RSSI: '), (c.rssi || '-') + ' dBm' ])
							]));
							grid.appendChild(E('tr', { 'class': 'tr' }, [
								E('td', { 'class': 'td', 'colspan': '2' }, [ E('b', {}, 'Cell ID: '), (c.cellId || '-') + enbDec ]),
								E('td', { 'class': 'td' }, [ E('b', {}, 'TAC: '), c.tac || '-' ]),
								E('td', { 'class': 'td' }, [ E('b', {}, 'CQI: '), c.cqi || '-' ])
							]));
						} else if (isNr) {
							grid.appendChild(E('tr', { 'class': 'tr' }, [
								E('td', { 'class': 'td' }, [ E('b', {}, '频段 Band: '), 'n' + (c.band || '-') ]),
								E('td', { 'class': 'td' }, [ E('b', {}, '频点 NR-ARFCN: '), E('code', {}, c.arfcn || '-') ]),
								E('td', { 'class': 'td' }, [ E('b', {}, '物理小区 PCI: '), E('code', {}, c.pci || '-') ]),
								E('td', { 'class': 'td' }, [ E('b', {}, '子载波 SCS / 带宽: '), (c.scsKhz ? c.scsKhz + ' kHz' : '-') + ' / ' + (c.dlBw || '-') ])
							]));
							grid.appendChild(E('tr', { 'class': 'tr' }, [
								E('td', { 'class': 'td' }, [ E('b', {}, 'RSRP: '), rsrpBadge(c.rsrp) ]),
								E('td', { 'class': 'td' }, [ E('b', {}, 'RSRQ: '), (c.rsrq || '-') + ' dB' ]),
								E('td', { 'class': 'td' }, [ E('b', {}, 'SINR: '), c.sinr || '-' ]),
								E('td', { 'class': 'td' }, [ E('b', {}, 'Cell ID / TAC: '), (c.cellId || '-') + ' / ' + (c.tac || '-') ])
							]));
						} else {
							grid.appendChild(E('tr', { 'class': 'tr' }, [
								E('td', { 'class': 'td' }, 'UARFCN: ' + (c.uarfcn || '-')),
								E('td', { 'class': 'td' }, 'PSC: ' + (c.psc || '-')),
								E('td', { 'class': 'td' }, 'RSCP: ' + (c.rscp || '-')),
								E('td', { 'class': 'td' }, 'Cell ID / LAC: ' + (c.cellId || '-') + ' / ' + (c.lac || '-'))
							]));
						}

						body.appendChild(E('div', { 'style': 'border:1px solid #cbd5e1;border-radius:6px;padding:12px;margin-bottom:12px;background:#ffffff;' }, [
							E('div', { 'style': 'display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:6px;' }, [
								E('div', {}, titleNodes),
								fillBtn
							]),
							grid
						]));
					});
				}

				// Carrier Aggregation (QCAINFO)
				var caLines = (res.qcainfo || '').split(/\r?\n/).filter(function(l) { return l.trim().indexOf('+QCAINFO:') === 0; });
				if (caLines.length > 0) {
					body.appendChild(E('h4', { 'style': 'margin:10px 0 6px 0;' }, '载波聚合 (AT+QCAINFO)'));
					body.appendChild(E('pre', { 'style': 'background:#f8fafc;padding:8px;border-radius:6px;margin-bottom:12px;white-space:pre-wrap;font-size:12px;' }, caLines.join('\n')));
				}

				// Neighbour Cells table
				body.appendChild(E('h3', { 'style': 'margin-top:12px;' }, '附近邻区列表 (Neighbour Cells: ' + neighbours.length + ')'));
				if (neighbours.length === 0) {
					body.appendChild(E('p', { 'style': 'color:#64748b;' }, '暂无检测到邻区信息。'));
				} else {
					var ntbl = E('table', { 'class': 'table' }, [
						E('tr', { 'class': 'tr table-titles' }, [
							E('th', { 'class': 'th' }, '类型'),
							E('th', { 'class': 'th' }, '制式'),
							E('th', { 'class': 'th' }, '频点 (EARFCN)'),
							E('th', { 'class': 'th' }, 'PCI'),
							E('th', { 'class': 'th' }, 'RSRP'),
							E('th', { 'class': 'th' }, 'RSRQ'),
							E('th', { 'class': 'th' }, 'RSSI'),
							E('th', { 'class': 'th' }, '操作')
						])
					]);
					neighbours.forEach(function(n) {
						var canLock = (n.rat === 'LTE' && /^\d+$/.test(n.earfcn) && /^\d+$/.test(n.pci));
						ntbl.appendChild(E('tr', { 'class': 'tr' }, [
							E('td', { 'class': 'td' }, n.kind),
							E('td', { 'class': 'td' }, n.rat),
							E('td', { 'class': 'td' }, E('code', {}, n.earfcn)),
							E('td', { 'class': 'td' }, E('code', {}, n.pci)),
							E('td', { 'class': 'td' }, /^\-?\d+$/.test(n.rsrp) ? rsrpBadge(n.rsrp) : n.rsrp),
							E('td', { 'class': 'td' }, n.rsrq),
							E('td', { 'class': 'td' }, n.rssi),
							E('td', { 'class': 'td' }, canLock ? E('button', {
								'class': 'cbi-button cbi-button-neutral',
								'click': function() { fill4g(n.earfcn, n.pci); }
							}, '填入 4G 锁定') : '-')
						]));
					});
					body.appendChild(ntbl);
				}

				// Cell Lock status & forms
				body.appendChild(E('h3', { 'style': 'margin-top:18px;' }, '锁定小区 / 解锁小区 (AT+QNWLOCK)'));
				body.appendChild(E('div', { 'style': 'padding:10px 12px;border-radius:6px;background:#f8fafc;border:1px solid #e2e8f0;margin-bottom:12px;' }, [
					E('div', { 'style': 'margin-bottom:4px;' }, [
						E('b', {}, '当前 4G 锁定状态：'),
						badge(lk4.summary, lk4.locked ? '#fef9c3' : '#f1f5f9', lk4.locked ? '#854d0e' : '#475569')
					]),
					E('div', { 'style': 'margin-bottom:4px;' }, [
						E('b', {}, '当前 5G 锁定状态：'),
						badge(lk5.summary, lk5.locked ? '#fef9c3' : '#f1f5f9', lk5.locked ? '#854d0e' : '#475569')
					]),
					E('div', { 'style': 'font-size:12px;color:#64748b;' }, '重启保存策略 (save_ctrl): 4G=' + (saveCtrl.lte ? '保存' : '临时') + '，5G=' + (saveCtrl.nr ? '保存' : '临时') + ' (原始: ' + saveCtrl.text + ')')
				]));

				body.appendChild(E('div', { 'style': 'margin-bottom:12px;display:flex;gap:16px;flex-wrap:wrap;font-size:13px;' }, [
					E('label', { 'style': 'display:inline-flex;align-items:center;gap:6px;cursor:pointer;' }, [
						saveChk, '重启后保持锁定 (AT+QNWLOCK="save_ctrl")（不勾选则重启自动解锁，防止锁错失联）'
					]),
					E('label', { 'style': 'display:inline-flex;align-items:center;gap:6px;cursor:pointer;' }, [
						rfBounceChk, '锁定/解锁后自动重启射频 (CFUN=4→1) 使其立即生效'
					])
				]));

				var lockTable = E('table', { 'class': 'table' }, [
					E('tr', { 'class': 'tr' }, [
						E('td', { 'class': 'td', 'style': 'width:160px;font-weight:bold;' }, '锁定 4G LTE 小区'),
						E('td', { 'class': 'td' }, E('div', { 'style': 'display:flex;align-items:center;gap:8px;flex-wrap:wrap;' }, [
							E('span', {}, 'EARFCN:'), lteEarfcnIn,
							E('span', {}, 'PCI:'), ltePciIn,
							E('button', {
								'class': 'cbi-button cbi-button-apply',
								'click': function() {
									var f = lteEarfcnIn.value.trim(), p = ltePciIn.value.trim();
									if (!/^\d+$/.test(f) || !/^\d+$/.test(p)) {
										ui.addNotification(null, E('p', '请输入合法的整数 EARFCN 和 PCI (0–503)。'), 'error');
										return;
									}
									ui.showModal('正在锁定 4G 小区', [ E('p', { 'class': 'spinning' }, '正在下发 AT+QNWLOCK="common/4g",1,' + f + ',' + p + ' ...') ]);
									ctlJson([ 'cell_lock_4g', f, p, saveChk.checked ? '1' : '0', rfBounceChk.checked ? '1' : '0' ]).then(function(r) {
										ui.hideModal();
										if (r && r.ok) {
											ui.addNotification(null, E('p', '已成功锁定 4G 小区：EARFCN=' + f + ', PCI=' + p), 'info');
										} else {
											ui.addNotification(null, E('pre', {}, (r && (r.error || r.raw)) || '锁定失败'), 'error');
										}
										refreshStatusBar();
										renderCell();
									});
								}
							}, '锁定 4G 小区'),
							E('button', {
								'class': 'cbi-button cbi-button-neutral',
								'click': function() {
									ui.showModal('正在解锁 4G 小区', [ E('p', { 'class': 'spinning' }, '正在下发 AT+QNWLOCK="common/4g",0 ...') ]);
									ctlJson([ 'cell_unlock', '4g', rfBounceChk.checked ? '1' : '0' ]).then(function(r) {
										ui.hideModal();
										ui.addNotification(null, E('p', (r && r.ok) ? '已解锁 4G 小区。' : ('解锁失败: ' + ((r && r.raw) || ''))), (r && r.ok) ? 'info' : 'error');
										refreshStatusBar();
										renderCell();
									});
								}
							}, '解锁 4G')
						]))
					]),
					E('tr', { 'class': 'tr' }, [
						E('td', { 'class': 'td', 'style': 'width:160px;font-weight:bold;' }, '锁定 5G NR SA 小区'),
						E('td', { 'class': 'td' }, E('div', { 'style': 'display:flex;align-items:center;gap:8px;flex-wrap:wrap;' }, [
							E('span', {}, 'PCI:'), nrPciIn,
							E('span', {}, 'NR-ARFCN:'), nrArfcnIn,
							E('span', {}, 'SCS:'), nrScsSel,
							E('span', {}, 'Band:'), nrBandIn,
							E('button', {
								'class': 'cbi-button cbi-button-apply',
								'click': function() {
									var p = nrPciIn.value.trim(), f = nrArfcnIn.value.trim(), scs = nrScsSel.value, b = nrBandIn.value.trim();
									if (!/^\d+$/.test(p) || !/^\d+$/.test(f) || !/^\d+$/.test(b)) {
										ui.addNotification(null, E('p', '请输入合法的整数 PCI (0–1007)、NR-ARFCN 和 Band (如 78)。'), 'error');
										return;
									}
									ui.showModal('正在锁定 5G 小区', [ E('p', { 'class': 'spinning' }, '正在下发 AT+QNWLOCK="common/5g",' + p + ',' + f + ',' + scs + ',' + b + ' ...') ]);
									ctlJson([ 'cell_lock_5g', p, f, scs, b, saveChk.checked ? '1' : '0', rfBounceChk.checked ? '1' : '0' ]).then(function(r) {
										ui.hideModal();
										if (r && r.ok) {
											ui.addNotification(null, E('p', '已成功锁定 5G 小区：PCI=' + p + ', ARFCN=' + f + ', SCS=' + scs + 'kHz, Band=n' + b), 'info');
										} else {
											ui.addNotification(null, E('pre', {}, (r && (r.error || r.raw)) || '锁定失败'), 'error');
										}
										refreshStatusBar();
										renderCell();
									});
								}
							}, '锁定 5G 小区'),
							E('button', {
								'class': 'cbi-button cbi-button-neutral',
								'click': function() {
									ui.showModal('正在解锁 5G 小区', [ E('p', { 'class': 'spinning' }, '正在下发 AT+QNWLOCK="common/5g",0 ...') ]);
									ctlJson([ 'cell_unlock', '5g', rfBounceChk.checked ? '1' : '0' ]).then(function(r) {
										ui.hideModal();
										ui.addNotification(null, E('p', (r && r.ok) ? '已解锁 5G 小区。' : ('解锁失败: ' + ((r && r.raw) || ''))), (r && r.ok) ? 'info' : 'error');
										refreshStatusBar();
										renderCell();
									});
								}
							}, '解锁 5G')
						]))
					])
				]);
				body.appendChild(lockTable);

				body.appendChild(E('div', { 'style': 'margin-top:10px;display:flex;gap:8px;flex-wrap:wrap;' }, [
					E('button', {
						'class': 'cbi-button cbi-button-remove',
						'click': function() {
							ui.showModal('正在解锁全部小区', [ E('p', { 'class': 'spinning' }, '正在清除 4G & 5G 小区锁定...') ]);
							ctlJson([ 'cell_unlock', 'all', rfBounceChk.checked ? '1' : '0' ]).then(function(r) {
								ui.hideModal();
								ui.addNotification(null, E('p', (r && r.ok) ? '已解锁全部 4G / 5G 小区锁定。' : ('解锁失败: ' + ((r && r.raw) || ''))), (r && r.ok) ? 'info' : 'error');
								refreshStatusBar();
								renderCell();
							});
						}
					}, '一键解锁全部小区 (4G + 5G)')
				]));

				body.appendChild(E('details', { 'style': 'margin-top:14px;' }, [
					E('summary', { 'style': 'cursor:pointer;color:#64748b;font-size:12px;' }, '查看原始 AT+QENG / AT+QNWLOCK 返回'),
					E('pre', { 'style': 'background:#f8fafc;padding:8px;border-radius:6px;white-space:pre-wrap;font-size:12px;margin-top:6px;' },
						'=== servingcell ===\n' + (res.servingcell || '').trim() +
						'\n\n=== neighbourcell ===\n' + (res.neighbourcell || '').trim() +
						'\n\n=== QNWLOCK ===\n' + (res.lock4g || '').trim() + '\n' + (res.lock5g || '').trim() + '\n' + (res.save_ctrl || '').trim())
				]));
			});
		}

		// ============================================================
		// Tab 4: 搜网与选网 (Feature A: Async AT+COPS=? / Join / Auto AT+COPS=0)
		// ============================================================
		function renderNetwork() {
			setActive('network');
			body.innerHTML = '';

			var curBox = E('div', { 'style': 'padding:10px 12px;border-radius:6px;background:#f8fafc;border:1px solid #e2e8f0;margin-bottom:12px;' }, '正在读取当前注网状态...');
			var scanStatusBox = E('div', { 'style': 'margin-bottom:12px;' });
			var selectStatusBox = E('div', { 'style': 'margin-bottom:12px;' });
			var resultBox = E('div', {});

			var startScanBtn = E('button', {
				'class': 'cbi-button cbi-button-apply',
				'click': function() {
					ctlJson([ 'cops_scan_start' ]).then(function(r) {
						if (!r || !r.ok) {
							ui.addNotification(null, E('p', (r && r.error) || '无法启动搜网'), 'error');
							return;
						}
						refreshStatusBar();
						pollNetworkState();
					});
				}
			}, '开始搜寻网络 (AT+COPS=?)');

			var stopScanBtn = E('button', {
				'class': 'cbi-button cbi-button-remove',
				'style': 'margin-left:8px;display:none;',
				'click': function() {
					ctlJson([ 'cops_scan_stop' ]).then(function() {
						ui.addNotification(null, E('p', '已取消搜网任务。'), 'info');
						refreshStatusBar();
						pollNetworkState();
					});
				}
			}, '取消搜网');

			var autoSelectBtn = E('button', {
				'class': 'cbi-button cbi-button-action',
				'click': function() {
					triggerSelect('auto', '', '');
				}
			}, '自动搜网 (AT+COPS=0)');

			var stopSelectBtn = E('button', {
				'class': 'cbi-button cbi-button-remove',
				'style': 'margin-left:8px;display:none;',
				'click': function() {
					ctlJson([ 'cops_select_stop' ]).then(function() {
						ui.addNotification(null, E('p', '已取消选网任务。'), 'info');
						refreshStatusBar();
						pollNetworkState();
					});
				}
			}, '取消选网');

			function triggerSelect(mode, numeric, act) {
				var args = (mode === 'auto') ? [ 'cops_select_start', 'auto' ] : [ 'cops_select_start', 'manual', numeric, act || '' ];
				ctlJson(args).then(function(r) {
					if (!r || !r.ok) {
						ui.addNotification(null, E('p', (r && r.error) || '无法启动选网'), 'error');
						return;
					}
					ui.addNotification(null, E('p', '已启动后台选网任务：' + (r.cmd || '') + '，请等待结果...'), 'info');
					refreshStatusBar();
					pollNetworkState();
				});
			}

			body.appendChild(E('h3', {}, '搜寻周边运营商与手动/自动选网'));
			body.appendChild(E('p', { 'style': 'color:#64748b;font-size:12px;margin-top:0;' },
				'提示：AT+COPS=? 全频段搜网通常耗时 40–120 秒（手册上限 180 秒）。为避免 RM520N 模组在活跃数据连接下报 +CME ERROR: 3，搜网期间后台会自动短暂断开 PS 数据连接 (AT+CGATT=0) 并在完成或取消后自动恢复联网；全程采用后台异步任务 + 轮询，不会触发 LuCI 超时。'));
			body.appendChild(curBox);
			body.appendChild(E('div', { 'style': 'margin-bottom:12px;display:flex;align-items:center;flex-wrap:wrap;gap:6px;' }, [
				startScanBtn, stopScanBtn
			]));
			body.appendChild(scanStatusBox);
			body.appendChild(selectStatusBox);
			body.appendChild(resultBox);
			body.appendChild(E('div', { 'style': 'margin-top:16px;padding-top:12px;border-top:1px solid #e2e8f0;display:flex;align-items:center;gap:8px;flex-wrap:wrap;' }, [
				autoSelectBtn,
				stopSelectBtn,
				E('span', { 'style': 'color:#64748b;font-size:12px;' }, '恢复自动选择运营商并自动注册最佳网络 (AT+COPS=0)')
			]));

			var wasRunning = false;

			function updateCurrentBox(st) {
				curBox.innerHTML = '';
				if (!st || !st.ok) {
					curBox.textContent = '无法获取当前注网状态';
					return;
				}
				if (st.busy) {
					curBox.appendChild(E('span', { 'style': 'color:#1e40af;' }, '后台任务执行中，完成后将自动刷新当前运营商状态...'));
					return;
				}
				var c = parseCopsCurrent(st.cops || '');
				if (!c) {
					curBox.textContent = '当前未注册运营商 (' + (st.cops || '-') + ')';
					return;
				}
				curBox.appendChild(E('div', { 'style': 'display:flex;align-items:center;gap:10px;flex-wrap:wrap;' }, [
					E('b', {}, '当前注网状态：'),
					badge(c.modeText, c.mode === '0' ? '#dcfce7' : '#dbeafe', c.mode === '0' ? '#166534' : '#1e40af'),
					E('span', {}, '运营商: ' + (c.oper || '无')),
					c.actText ? badge(c.actText, '#f1f5f9', '#334155') : ''
				]));
			}

			function renderScanResult(scan, isAnyBusy) {
				scanStatusBox.innerHTML = '';
				resultBox.innerHTML = '';

				var st = (scan && scan.status) || 'idle';
				var elapsed = (scan && scan.elapsed) || 0;

				startScanBtn.disabled = isAnyBusy;
				stopScanBtn.style.display = (st === 'running') ? '' : 'none';

				if (st === 'running') {
					scanStatusBox.appendChild(E('div', { 'style': 'padding:10px 12px;border-radius:6px;background:#eff6ff;border:1px solid #93c5fd;color:#1e3a8a;' }, [
						E('p', { 'class': 'spinning', 'style': 'margin:0;' }, '正在后台搜寻周边运营商网络 (AT+COPS=?)，已耗时 ' + elapsed + ' 秒（最长可能需要 1–3 分钟，请耐心等待）...')
					]));
				} else if (st === 'done') {
					var ops = parseCopsScanList(scan.raw || '');
					scanStatusBox.appendChild(E('div', { 'style': 'padding:8px 12px;border-radius:6px;background:#f0fdf4;border:1px solid #86efac;color:#166534;font-size:13px;' },
						'搜网完成（耗时 ' + elapsed + ' 秒），共发现 ' + ops.length + ' 条运营商网络记录：'));

					if (ops.length === 0) {
						resultBox.appendChild(E('p', { 'style': 'color:#64748b;' }, '未解析到可用运营商，请查看下方原始返回。'));
					} else {
						var tbl = E('table', { 'class': 'table' }, [
							E('tr', { 'class': 'tr table-titles' }, [
								E('th', { 'class': 'th' }, '状态'),
								E('th', { 'class': 'th' }, '运营商名称 (长名)'),
								E('th', { 'class': 'th' }, '简称'),
								E('th', { 'class': 'th' }, 'PLMN 代码'),
								E('th', { 'class': 'th' }, '网络制式 (AcT)'),
								E('th', { 'class': 'th' }, '操作')
							])
						]);
						ops.forEach(function(op) {
							var statBadge = op.stat === '2' ? badge('当前网络', '#dcfce7', '#166534') :
								(op.stat === '1' ? badge('可用', '#dbeafe', '#1e40af') :
									(op.stat === '3' ? badge('禁用', '#fee2e2', '#991b1b') : badge('未知', '#f1f5f9', '#475569')));
							var joinBtn = E('button', {
								'class': 'cbi-button ' + (op.stat === '3' ? 'cbi-button-neutral' : 'cbi-button-apply'),
								'disabled': isAnyBusy ? true : null,
								'click': function() {
									if (op.stat === '3' && !window.confirm('网络 ' + op.longName + ' (' + op.numeric + ') 被 SIM 卡标记为“禁用”，仍要尝试强行加入吗？')) {
										return;
									}
									triggerSelect('manual', op.numeric, op.act);
								}
							}, '加入此网络');
							tbl.appendChild(E('tr', { 'class': 'tr' }, [
								E('td', { 'class': 'td' }, statBadge),
								E('td', { 'class': 'td', 'style': 'font-weight:bold;' }, op.longName),
								E('td', { 'class': 'td' }, op.shortName),
								E('td', { 'class': 'td' }, E('code', {}, op.numeric)),
								E('td', { 'class': 'td' }, op.act ? actLabel(op.act) + ' (' + op.act + ')' : '-'),
								E('td', { 'class': 'td' }, joinBtn)
							]));
						});
						resultBox.appendChild(tbl);
					}
					resultBox.appendChild(E('details', { 'style': 'margin-top:8px;' }, [
						E('summary', { 'style': 'cursor:pointer;color:#64748b;font-size:12px;' }, '查看原始 AT+COPS=? 响应'),
						E('pre', { 'style': 'background:#f8fafc;padding:8px;border-radius:6px;white-space:pre-wrap;font-size:12px;' }, (scan.raw || '').trim())
					]));
				} else if (st === 'error') {
					scanStatusBox.appendChild(E('div', { 'style': 'padding:10px 12px;border-radius:6px;background:#fef2f2;border:1px solid #fca5a5;color:#991b1b;' }, [
						E('b', {}, '搜网失败（耗时 ' + elapsed + ' 秒）：'),
						E('pre', { 'style': 'margin:6px 0 0 0;white-space:pre-wrap;font-size:12px;' }, (scan.raw || '无返回').trim())
					]));
				} else if (st === 'cancelled') {
					scanStatusBox.appendChild(E('div', { 'style': 'padding:8px 12px;border-radius:6px;background:#f1f5f9;color:#475569;font-size:13px;' }, '上次搜网已取消。'));
				}
			}

			function renderSelectState(sel, isAnyBusy) {
				selectStatusBox.innerHTML = '';
				var st = (sel && sel.status) || 'idle';
				var elapsed = (sel && sel.elapsed) || 0;
				autoSelectBtn.disabled = isAnyBusy;
				stopSelectBtn.style.display = (st === 'running') ? '' : 'none';

				if (st === 'running') {
					selectStatusBox.appendChild(E('div', { 'style': 'padding:10px 12px;border-radius:6px;background:#eff6ff;border:1px solid #93c5fd;color:#1e3a8a;' }, [
						E('p', { 'class': 'spinning', 'style': 'margin:0;' }, '正在后台执行选网指令 ' + (sel.cmd || '') + '，已耗时 ' + elapsed + ' 秒...')
					]));
				} else if (st === 'done' && sel.cmd) {
					selectStatusBox.appendChild(E('div', { 'style': 'padding:8px 12px;border-radius:6px;background:#f0fdf4;border:1px solid #86efac;color:#166534;font-size:13px;' }, [
						E('b', {}, '最近选网成功：'),
						sel.cmd + '（耗时 ' + elapsed + ' 秒）' + (sel.cops ? ' → ' + cleanAtValue(sel.cops, '+COPS:') : '')
					]));
				} else if (st === 'error' && sel.cmd) {
					selectStatusBox.appendChild(E('div', { 'style': 'padding:8px 12px;border-radius:6px;background:#fef2f2;border:1px solid #fca5a5;color:#991b1b;font-size:13px;' }, [
						E('b', {}, '最近选网失败：'),
						sel.cmd + '（耗时 ' + elapsed + ' 秒）',
						E('pre', { 'style': 'margin:4px 0 0 0;white-space:pre-wrap;font-size:12px;' }, (sel.raw || '').trim())
					]));
				}
			}

			function pollNetworkState() {
				Promise.all([
					ctlJson([ 'cops_scan_status' ]),
					ctlJson([ 'cops_select_status' ])
				]).then(function(res) {
					if (currentTab !== 'network') return;
					var scan = res[0] || {};
					var sel = res[1] || {};
					var running = (scan.status === 'running' || sel.status === 'running');

					renderScanResult(scan, running);
					renderSelectState(sel, running);

					if (!running) {
						clearTimers();
						ctlJson([ 'status_bar' ]).then(function(st) {
							if (currentTab !== 'network') return;
							updateCurrentBox(st);
							if (wasRunning) {
								wasRunning = false;
								refreshStatusBar();
							}
						});
					} else {
						wasRunning = true;
						updateCurrentBox({ ok: true, busy: true });
						if (activeTimers.length === 0) {
							activeTimers.push(setInterval(pollNetworkState, 2000));
						}
					}
				});
			}

			pollNetworkState();
		}

		// ============================================================
		// Tab 5: IMEI 管理 (Feature B: Modify + Multi-IMEI Text Store)
		// ============================================================
		function renderImei() {
			setActive('imei');
			body.innerHTML = '<p>正在读取当前 IMEI 与保存列表...</p>';
			ctlJson([ 'imei_list' ]).then(function(res) {
				body.innerHTML = '';
				if (!res || !res.ok) {
					body.appendChild(E('div', { 'style': 'padding:10px;background:#fef2f2;border-radius:6px;color:#991b1b;' }, (res && res.error) || '读取失败'));
					return;
				}
				var curImei = res.current_imei || '';
				var items = Array.isArray(res.items) ? res.items : [];
				var curNote = '';
				items.forEach(function(it) {
					if (it.imei === curImei) curNote = it.note || '';
				});

				// Current IMEI banner
				body.appendChild(E('div', { 'style': 'padding:12px 14px;border-radius:6px;background:#f8fafc;border:1px solid #cbd5e1;margin-bottom:14px;display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:8px;' }, [
					E('div', {}, [
						E('div', { 'style': 'font-size:12px;color:#64748b;' }, '当前模组 IMEI（文本存储：' + (res.file || '/etc/pcat-modem-imeis.txt') + '，格式：IMEI码:备注）'),
						E('div', { 'style': 'font-size:20px;font-weight:bold;font-family:monospace;margin-top:4px;display:flex;align-items:center;gap:8px;flex-wrap:wrap;' }, [
							curImei || '无法读取（请确认串口空闲）',
							curNote ? badge(curNote, '#dcfce7', '#166534') : ''
						])
					]),
					E('button', { 'class': 'cbi-button cbi-button-action', 'click': renderImei }, '刷新 IMEI')
				]));

				// Form to add / modify IMEI
				var imeiIn = E('input', { 'type': 'text', 'class': 'cbi-input-text', 'style': 'width:200px;font-family:monospace;', 'maxlength': '15', 'placeholder': '输入 15 位数字 IMEI' });
				var noteIn = E('input', { 'type': 'text', 'class': 'cbi-input-text', 'style': 'width:200px;', 'placeholder': '备注，例如：备用机1' });
				var luhnHint = E('span', { 'style': 'font-size:12px;margin-left:8px;' }, '');
				var fix14Btn = E('button', {
					'class': 'cbi-button cbi-button-neutral',
					'style': 'display:none;margin-left:6px;',
					'click': function() {
						var v = imeiIn.value.replace(/\D/g, '');
						if (v.length === 14) {
							imeiIn.value = v + luhnCheckDigit(v);
							updateImeiValidation();
						}
					}
				}, '补齐第 15 位校验码');

				var saveToListChk = E('input', { 'type': 'checkbox', 'checked': true });
				var rebootAfterChk = E('input', { 'type': 'checkbox', 'checked': true });

				function updateImeiValidation() {
					var v = imeiIn.value.trim();
					fix14Btn.style.display = 'none';
					if (!v) {
						luhnHint.textContent = '';
						return;
					}
					if (!/^\d+$/.test(v)) {
						luhnHint.style.color = '#b91c1c';
						luhnHint.textContent = '仅允许纯数字';
					} else if (v.length === 14) {
						luhnHint.style.color = '#1d4ed8';
						luhnHint.textContent = '已输入 14 位，建议校验码为 ' + luhnCheckDigit(v);
						fix14Btn.style.display = '';
					} else if (v.length < 15) {
						luhnHint.style.color = '#64748b';
						luhnHint.textContent = '当前 ' + v.length + ' / 15 位';
					} else if (v.length === 15) {
						if (isValidLuhnImei(v)) {
							luhnHint.style.color = '#15803d';
							luhnHint.textContent = '✓ 15 位合法 IMEI (Luhn 校验通过)';
						} else {
							luhnHint.style.color = '#b45309';
							luhnHint.textContent = '⚠ 15 位数字，但 Luhn 校验位不匹配（理论末位应为 ' + luhnCheckDigit(v.substr(0, 14)) + '）';
						}
					}
				}
				imeiIn.addEventListener('input', updateImeiValidation);

				function doWriteImei(targetImei, targetNote, shouldSave, shouldReboot) {
					if (!/^\d{15}$/.test(targetImei)) {
						ui.addNotification(null, E('p', 'IMEI 必须为 15 位纯数字。'), 'error');
						return;
					}
					if (!isValidLuhnImei(targetImei)) {
						if (!window.confirm('该 IMEI (' + targetImei + ') 未通过标准 Luhn 校验（第 15 位理论应为 ' + luhnCheckDigit(targetImei.substr(0, 14)) + '），仍要强行写入模组吗？')) {
							return;
						}
					}
					if (!window.confirm('确认将模组 IMEI 修改为 ' + targetImei + (targetNote ? '（' + targetNote + '）' : '') + '？' + (shouldReboot ? '\n写入成功后将自动重启模组使新 IMEI 生效（约需 20 秒断网）。' : ''))) {
						return;
					}
					ui.showModal('正在写入 IMEI', [ E('p', { 'class': 'spinning' }, '正在切换飞行模式并执行 AT+EGMR=1,7,"' + targetImei + '" ...') ]);
					ctlJson([ 'imei_set', targetImei, targetNote || '', shouldSave ? '1' : '0', shouldReboot ? '1' : '0' ]).then(function(r) {
						ui.hideModal();
						if (r && r.ok) {
							if (r.rebooted) {
								showRebootCountdown('IMEI 写入成功，正在重启模组', 20).then(function() {
									ui.addNotification(null, E('p', '模组已重启完成，正在验证当前 IMEI。'), 'info');
									refreshStatusBar();
									renderImei();
								});
							} else {
								ui.addNotification(null, E('p', 'IMEI 已写入 (' + (r.verified_imei || targetImei) + ')，建议重启模组 (AT+CFUN=1,1) 以向基站完全生效。'), 'info');
								refreshStatusBar();
								renderImei();
							}
						} else {
							ui.addNotification(null, E('pre', {}, (r && (r.error || r.raw)) || 'IMEI 写入失败'), 'error');
							refreshStatusBar();
						}
					});
				}

				// Saved IMEIs table
				body.appendChild(E('h3', {}, '已保存的 IMEI 列表 (' + items.length + ')'));
				var tbl = E('table', { 'class': 'table' }, [
					E('tr', { 'class': 'tr table-titles' }, [
						E('th', { 'class': 'th' }, 'IMEI 码'),
						E('th', { 'class': 'th' }, '备注'),
						E('th', { 'class': 'th' }, '状态'),
						E('th', { 'class': 'th' }, '操作')
					])
				]);

				if (items.length === 0) {
					tbl.appendChild(E('tr', { 'class': 'tr' }, [
						E('td', { 'class': 'td', 'colspan': '4', 'style': 'color:#64748b;' }, '暂无保存记录。')
					]));
				} else {
					items.forEach(function(it) {
						var isCur = (it.imei === curImei);
						tbl.appendChild(E('tr', { 'class': 'tr' }, [
							E('td', { 'class': 'td', 'style': 'font-family:monospace;font-weight:bold;' }, it.imei),
							E('td', { 'class': 'td' }, it.note || '-'),
							E('td', { 'class': 'td' }, isCur ? badge('当前使用', '#dcfce7', '#166534') : badge('已保存', '#f1f5f9', '#475569')),
							E('td', { 'class': 'td' }, E('div', { 'style': 'display:flex;gap:6px;flex-wrap:wrap;' }, [
								E('button', {
									'class': 'cbi-button ' + (isCur ? 'cbi-button-neutral' : 'cbi-button-apply'),
									'click': function() {
										doWriteImei(it.imei, it.note, false, rebootAfterChk.checked);
									}
								}, isCur ? '重新写入' : '应用此 IMEI'),
								E('button', {
									'class': 'cbi-button cbi-button-neutral',
									'click': function() {
										var nn = window.prompt('修改 IMEI (' + it.imei + ') 的备注：', it.note || '');
										if (nn !== null) {
											ctlJson([ 'imei_save', it.imei, nn ]).then(function(r) {
												if (r && r.ok) renderImei();
												else ui.addNotification(null, E('p', (r && r.error) || '保存失败'), 'error');
											});
										}
									}
								}, '改备注'),
								E('button', {
									'class': 'cbi-button cbi-button-remove',
									'click': function() {
										if (!window.confirm('确认从保存列表中删除 ' + it.imei + '（' + (it.note || '') + '）？\n（仅删除记录，不会修改模组当前 IMEI）')) return;
										ctlJson([ 'imei_delete', it.imei ]).then(renderImei);
									}
								}, '删除')
							]))
						]));
					});
				}
				body.appendChild(tbl);

				// Add / write form section
				body.appendChild(E('h3', { 'style': 'margin-top:18px;' }, '添加 / 修改 IMEI'));
				body.appendChild(E('div', { 'style': 'padding:12px;border-radius:6px;background:#f8fafc;border:1px solid #e2e8f0;' }, [
					E('div', { 'style': 'display:flex;align-items:center;gap:8px;flex-wrap:wrap;margin-bottom:8px;' }, [
						E('b', {}, 'IMEI 码：'), imeiIn,
						E('b', { 'style': 'margin-left:6px;' }, '备注：'), noteIn,
						E('button', {
							'class': 'cbi-button cbi-button-neutral',
							'click': function() {
								var tac = (curImei && /^\d{8}/.test(curImei)) ? curImei.substr(0, 8) : '35693803';
								imeiIn.value = generateRandomImei(tac);
								if (!noteIn.value.trim()) noteIn.value = '随机生成';
								updateImeiValidation();
							}
						}, '随机生成合法 IMEI')
					]),
					E('div', { 'style': 'margin-bottom:10px;min-height:20px;' }, [ luhnHint, fix14Btn ]),
					E('div', { 'style': 'display:flex;gap:16px;flex-wrap:wrap;margin-bottom:12px;font-size:13px;' }, [
						E('label', { 'style': 'display:inline-flex;align-items:center;gap:6px;cursor:pointer;' }, [ saveToListChk, '写入时自动保存到列表' ]),
						E('label', { 'style': 'display:inline-flex;align-items:center;gap:6px;cursor:pointer;' }, [ rebootAfterChk, '写入后自动重启模组 (AT+CFUN=1,1) 使新 IMEI 生效' ])
					]),
					E('div', { 'style': 'display:flex;gap:8px;flex-wrap:wrap;' }, [
						E('button', {
							'class': 'cbi-button cbi-button-action',
							'click': function() {
								var v = imeiIn.value.trim(), n = noteIn.value.trim() || '未命名';
								if (!/^\d{15}$/.test(v)) {
									ui.addNotification(null, E('p', '请先输入 15 位纯数字 IMEI。'), 'error');
									return;
								}
								ctlJson([ 'imei_save', v, n ]).then(function(r) {
									if (r && r.ok) {
										ui.addNotification(null, E('p', '已保存 ' + v + ':' + n + ' 到文本文件。'), 'info');
										renderImei();
									} else {
										ui.addNotification(null, E('p', (r && r.error) || '保存失败'), 'error');
									}
								});
							}
						}, '仅保存到列表'),
						E('button', {
							'class': 'cbi-button cbi-button-apply',
							'click': function() {
								doWriteImei(imeiIn.value.trim(), noteIn.value.trim(), saveToListChk.checked, rebootAfterChk.checked);
							}
						}, '立即写入模组 (AT+EGMR=1,7)')
					])
				]));
			});
		}

		// ============================================================
		// Tab 6: 模组设置 (Feature D: Flight Mode, Feature E: nr5g_disable_mode, Global Bands, AT Console)
		// ============================================================
		function renderSettings() {
			setActive('settings');
			body.innerHTML = '<p>正在读取模组设置与频段配置...</p>';
			ctlJson([ 'settings_info' ]).then(function(res) {
				body.innerHTML = '';
				if (!res || !res.ok) {
					body.appendChild(E('div', { 'style': 'padding:10px;background:#fef2f2;border-radius:6px;color:#991b1b;' }, (res && res.error) || '读取失败'));
					body.appendChild(E('button', { 'class': 'cbi-button cbi-button-action', 'style': 'margin-top:10px;', 'click': renderSettings }, '重试'));
					return;
				}

				var curModeMatch = (res.mode_pref || '').match(/"mode_pref",([^\r\n]+)/);
				var curMode = curModeMatch ? curModeMatch[1].trim() : 'AUTO';
				var curNr5gDis = String(res.nr5g_disable_mode !== undefined ? res.nr5g_disable_mode : '0');
				var curCfun = String(res.cfun || '1');
				var curAuto5g = (String(res.auto_enable_5g || '1') === '1');

				// ---- Section 1: Flight Mode & Modem Power (Feature D) ----
				body.appendChild(E('h3', {}, '飞行模式与模组射频控制 (AT+CFUN)'));
				var cfunStatusBadge = curCfun === '4' ? badge('当前：飞行模式 (CFUN=4，射频已关闭)', '#ffedd5', '#9a3412')
					: (curCfun === '0' ? badge('当前：最小功能模式 (CFUN=0)', '#fee2e2', '#991b1b')
						: badge('当前：正常模式 / 非飞行模式 (CFUN=1)', '#dcfce7', '#166534'));

				body.appendChild(E('div', { 'style': 'padding:12px;border-radius:6px;background:#f8fafc;border:1px solid #e2e8f0;margin-bottom:14px;' }, [
					E('div', { 'style': 'margin-bottom:10px;' }, [ cfunStatusBadge ]),
					E('div', { 'style': 'display:flex;gap:8px;flex-wrap:wrap;' }, [
						E('button', {
							'class': 'cbi-button cbi-button-apply',
							'click': function() {
								ui.showModal('切换正常模式', [ E('p', { 'class': 'spinning' }, '正在下发 AT+CFUN=1 ...') ]);
								ctlJson([ 'cfun_set', '1' ]).then(function(r) {
									ui.hideModal();
									ui.addNotification(null, E('p', (r && r.ok) ? '已切换至正常模式 (非飞行模式)。' : ('切换失败: ' + ((r && r.raw) || ''))), (r && r.ok) ? 'info' : 'error');
									refreshStatusBar();
									renderSettings();
								});
							}
						}, '正常模式 / 非飞行模式 (AT+CFUN=1)'),
						E('button', {
							'class': 'cbi-button cbi-button-neutral',
							'click': function() {
								ui.showModal('切换飞行模式', [ E('p', { 'class': 'spinning' }, '正在下发 AT+CFUN=4 ...') ]);
								ctlJson([ 'cfun_set', '4' ]).then(function(r) {
									ui.hideModal();
									ui.addNotification(null, E('p', (r && r.ok) ? '已进入飞行模式 (射频收发已关闭)。' : ('切换失败: ' + ((r && r.raw) || ''))), (r && r.ok) ? 'info' : 'error');
									refreshStatusBar();
									renderSettings();
								});
							}
						}, '飞行模式 (AT+CFUN=4)'),
						E('button', {
							'class': 'cbi-button cbi-button-action',
							'click': function() {
								ui.showModal('重启射频', [ E('p', { 'class': 'spinning' }, '正在执行 AT+CFUN=4 → 延时 2 秒 → AT+CFUN=1 ...') ]);
								ctlJson([ 'cfun_set', 'rf_reset' ]).then(function(r) {
									ui.hideModal();
									ui.addNotification(null, E('p', (r && r.ok) ? '射频已重启完成。' : ('执行失败: ' + ((r && r.raw) || ''))), (r && r.ok) ? 'info' : 'error');
									refreshStatusBar();
									renderSettings();
								});
							}
						}, '重启射频 (飞行→正常)'),
						E('button', {
							'class': 'cbi-button cbi-button-remove',
							'click': function() {
								if (!window.confirm('确认执行 AT+CFUN=1,1 重启 5G 模组？（约需 20 秒重新连接）')) return;
								ctlJson([ 'cfun_set', 'reboot' ]).then(function() {
									showRebootCountdown('正在重启模组', 20).then(function() {
										refreshStatusBar();
										renderSettings();
									});
								});
							}
						}, '重启模组 (AT+CFUN=1,1)')
					])
				]));

				// ---- Section 2: 5G Enable / Factory Reset Protection (Feature E) ----
				body.appendChild(E('h3', {}, '5G 开关与恢复出厂防禁 5G 设置 (nr5g_disable_mode)'));
				var nr5gSel = E('select', { 'class': 'cbi-input-select' }, [
					E('option', { 'value': '0', 'selected': curNr5gDis === '0' ? true : null }, '0 - 启用全部 5G (SA + NSA，推荐)'),
					E('option', { 'value': '1', 'selected': curNr5gDis === '1' ? true : null }, '1 - 禁用 5G SA (恢复出厂后常被置为此值)'),
					E('option', { 'value': '2', 'selected': curNr5gDis === '2' ? true : null }, '2 - 禁用 5G NSA')
				]);
				var auto5gChk = E('input', { 'type': 'checkbox', 'checked': curAuto5g ? true : null });
				auto5gChk.addEventListener('change', function() {
					ctlJson([ 'set_auto_5g', auto5gChk.checked ? '1' : '0' ]).then(function(r) {
						ui.addNotification(null, E('p', (r && r.ok)
							? (auto5gChk.checked ? '已开启开机自动检查 5G（仅在检测到非 0 时自动写 0）。' : '已关闭开机自动检查 5G。')
							: '保存失败'), (r && r.ok) ? 'info' : 'error');
						refreshStatusBar();
					});
				});

				body.appendChild(E('div', { 'style': 'padding:12px;border-radius:6px;background:#f8fafc;border:1px solid #e2e8f0;margin-bottom:14px;' }, [
					E('div', { 'style': 'display:flex;align-items:center;gap:8px;flex-wrap:wrap;margin-bottom:8px;' }, [
						E('b', {}, '当前 nr5g_disable_mode：'),
						nr5gSel,
						E('button', {
							'class': 'cbi-button cbi-button-apply',
							'click': function() {
								ctlJson([ 'nr5g_set', nr5gSel.value ]).then(function(r) {
									ui.addNotification(null, E('p', (r && r.ok) ? ('已设置 nr5g_disable_mode = ' + nr5gSel.value + '，立即生效。') : ('设置失败: ' + ((r && r.raw) || ''))), (r && r.ok) ? 'info' : 'error');
									refreshStatusBar();
									renderSettings();
								});
							}
						}, '应用 5G 模式'),
						E('button', {
							'class': 'cbi-button cbi-button-action',
							'click': function() {
								ctlJson([ 'nr5g_set', '0' ]).then(function(r) {
									ui.addNotification(null, E('p', (r && r.ok) ? '已恢复启用 5G (AT+QNWPREFCFG="nr5g_disable_mode",0)。' : ('操作失败: ' + ((r && r.raw) || ''))), (r && r.ok) ? 'info' : 'error');
									refreshStatusBar();
									renderSettings();
								});
							}
						}, '一键启用 5G (设为 0)')
					]),
					E('label', { 'style': 'display:inline-flex;align-items:center;gap:6px;cursor:pointer;font-size:13px;' }, [
						auto5gChk,
						'开机自动防护：路由器启动或固件恢复出厂后，若检测到 nr5g_disable_mode 不为 0，自动恢复为 0（正常为 0 时不写 NVM）'
					])
				]));

				// ---- Section 3: Mode & Global Bands ----
				var modeSel = E('select', { 'class': 'cbi-input-select' }, [
					E('option', { 'value': 'AUTO', 'selected': curMode === 'AUTO' ? true : null }, 'AUTO (全自动 5G/4G/3G)'),
					E('option', { 'value': 'NR5G', 'selected': curMode === 'NR5G' ? true : null }, '仅 5G (NR5G)'),
					E('option', { 'value': 'NR5G:LTE', 'selected': (curMode === 'NR5G:LTE' || curMode === 'LTE:NR5G') ? true : null }, '5G + 4G (NR5G:LTE)'),
					E('option', { 'value': 'LTE', 'selected': curMode === 'LTE' ? true : null }, '仅 4G (LTE)')
				]);
				var nrInput = E('input', { 'type': 'text', 'class': 'cbi-input-text', 'style': 'width:100%;max-width:560px;', 'placeholder': '留空不改，例如 1:2:3:5:7:8:20:28:38:40:41:66:71:77:78:79' });
				var nsaInput = E('input', { 'type': 'text', 'class': 'cbi-input-text', 'style': 'width:100%;max-width:560px;', 'placeholder': '留空不改，例如 1:2:3:5:7:8:20:28:38:40:41:66:71:77:78:79' });
				var lteInput = E('input', { 'type': 'text', 'class': 'cbi-input-text', 'style': 'width:100%;max-width:560px;', 'placeholder': '留空不改，例如 1:2:3:4:5:7:8:12:13:14:17:18:19:20:25:26:28:38:39:40:41:66:71' });

				body.appendChild(E('h3', {}, '当前模组频段状态'));
				body.appendChild(E('pre', { 'style': 'background:#f8f9fa;padding:8px;border-radius:6px;white-space:pre-wrap;font-size:12px;' },
					[ res.mode_pref, res.nr5g_disable_raw, res.nr5g_band, res.nsa_nr5g_band, res.lte_band ]
						.map(function(s) { return cleanAtValue(s, '+QNWPREFCFG:'); }).join('\n')));

				body.appendChild(E('h3', {}, '全球全频段锁定 / 解锁'));
				body.appendChild(E('table', { 'class': 'table' }, [
					E('tr', { 'class': 'tr' }, [ E('td', { 'class': 'td', 'style': 'width:210px;' }, '制式偏好 (mode_pref)'), E('td', { 'class': 'td' }, modeSel) ]),
					E('tr', { 'class': 'tr' }, [ E('td', { 'class': 'td' }, '5G SA 频段 (nr5g_band)'), E('td', { 'class': 'td' }, nrInput) ]),
					E('tr', { 'class': 'tr' }, [ E('td', { 'class': 'td' }, '5G NSA 频段 (nsa_nr5g_band)'), E('td', { 'class': 'td' }, nsaInput) ]),
					E('tr', { 'class': 'tr' }, [ E('td', { 'class': 'td' }, '4G LTE 频段 (lte_band)'), E('td', { 'class': 'td' }, lteInput) ])
				]));

				body.appendChild(E('div', { 'style': 'margin:10px 0;display:flex;gap:8px;flex-wrap:wrap;' }, [
					E('button', {
						'class': 'cbi-button cbi-button-apply',
						'click': function() {
							var seq = Promise.resolve();
							seq = seq.then(function() { return atCmd('AT+QNWPREFCFG="mode_pref",' + modeSel.value); });
							if (nrInput.value.trim()) seq = seq.then(function() { return atCmd('AT+QNWPREFCFG="nr5g_band",' + nrInput.value.trim()); });
							if (nsaInput.value.trim()) seq = seq.then(function() { return atCmd('AT+QNWPREFCFG="nsa_nr5g_band",' + nsaInput.value.trim()); });
							if (lteInput.value.trim()) seq = seq.then(function() { return atCmd('AT+QNWPREFCFG="lte_band",' + lteInput.value.trim()); });
							seq.then(function() {
								ui.addNotification(null, E('p', '制式与频段配置已下发至模组。'), 'info');
								refreshStatusBar();
								renderSettings();
							});
						}
					}, '应用频段与设置'),
					E('button', {
						'class': 'cbi-button cbi-button-neutral',
						'click': function() {
							ui.showModal('解锁全球全频段', [ E('p', { 'class': 'spinning' }, '正在恢复全球全频段并确保启用 5G (nr5g_disable_mode=0)...') ]);
							ctlJson([ 'unlock_global_bands' ]).then(function(r) {
								ui.hideModal();
								ui.addNotification(null, E('p', (r && r.ok) ? '已恢复全球全频段默认，并已设置 nr5g_disable_mode=0 启用 5G。' : ((r && r.error) || '操作失败')), (r && r.ok) ? 'info' : 'error');
								refreshStatusBar();
								renderSettings();
							});
						}
					}, '一键解锁全球全频段 (含启用 5G)')
				]));

				// ---- Section 4: AT Debug Console ----
				var atIn = E('input', { 'type': 'text', 'class': 'cbi-input-text', 'style': 'width:360px;font-family:monospace;', 'placeholder': '输入任意 AT 指令，例如 AT+CGDCONT?' });
				var atOut = E('pre', { 'style': 'background:#f8f9fa;padding:10px;border-radius:6px;margin-top:8px;min-height:42px;white-space:pre-wrap;' }, '');
				function sendAt() {
					if (!atIn.value.trim()) return;
					atOut.textContent = '执行中...';
					atCmd(atIn.value.trim(), 5000).then(function(out) { atOut.textContent = out; });
				}
				atIn.addEventListener('keydown', function(ev) { if (ev.key === 'Enter') sendAt(); });

				body.appendChild(E('h3', { 'style': 'margin-top:16px;' }, 'AT 指令调试控制台'));
				body.appendChild(E('div', {}, [
					atIn,
					E('button', {
						'class': 'cbi-button cbi-button-action',
						'style': 'margin-left:8px;',
						'click': sendAt
					}, '发送 AT'),
					atOut
				]));
			});
		}

		// ============================================================
		// Tab 7: 短信箱 (preserved)
		// ============================================================
		function renderSms() {
			setActive('sms');
			body.innerHTML = '<p>正在读取短信箱...</p>';
			atCmd('AT+CMGF=1').then(function() {
				return atCmd('AT+CSCS="UCS2"');
			}).then(function() {
				return atCmd('AT+CMGL="ALL"', 4000);
			}).then(function(raw) {
				body.innerHTML = '';
				var toIn = E('input', { 'type': 'text', 'class': 'cbi-input-text', 'placeholder': '收件人号码' });
				var msgIn = E('input', { 'type': 'text', 'class': 'cbi-input-text', 'style': 'width:340px;margin-left:8px;', 'placeholder': '英文/数字短信内容' });
				var sendBtn = E('button', {
					'class': 'cbi-button cbi-button-apply',
					'style': 'margin-left:8px;',
					'click': function() {
						if (!toIn.value || !msgIn.value) return;
						atCmd('AT+CSCS="GSM"').then(function() {
							return callExec('/usr/libexec/pcat-modem-ctl', [ 'sms_send', toIn.value, msgIn.value ]);
						}).then(function(r) {
							ui.addNotification(null, E('pre', {}, (r && r.stdout) || '已发送'), 'info');
							renderSms();
						});
					}
				}, '发送短信');

				body.appendChild(E('h3', {}, '发送短信'));
				body.appendChild(E('div', { 'style': 'margin-bottom:16px;' }, [ toIn, msgIn, sendBtn ]));
				body.appendChild(E('h3', {}, '收件箱'));
				var lines = raw.split(/\r?\n/);
				var tbl = E('table', { 'class': 'table' });
				for (var i = 0; i < lines.length; i++) {
					var m = lines[i].match(/^\+CMGL:\s*(\d+),"([^"]*)","([^"]*)",[^,]*,"([^"]*)"/);
					if (m) {
						var idx = m[1], sender = decodeHexUcs2(m[3]), time = m[4];
						var content = decodeHexUcs2((lines[i + 1] || '').trim());
						(function(sIdx) {
							tbl.appendChild(E('tr', { 'class': 'tr' }, [
								E('td', { 'class': 'td' }, sender),
								E('td', { 'class': 'td' }, time),
								E('td', { 'class': 'td' }, content),
								E('td', { 'class': 'td' }, E('button', {
									'class': 'cbi-button cbi-button-remove',
									'click': function() { atCmd('AT+CMGD=' + sIdx).then(renderSms); }
								}, '删除'))
							]));
						})(idx);
					}
				}
				body.appendChild(tbl);
				body.appendChild(E('button', { 'class': 'cbi-button cbi-button-neutral', 'style': 'margin-top:8px;', 'click': renderSms }, '刷新短信箱'));
			});
		}

		tabRenderers = {
			esim: renderEsim,
			info: renderInfo,
			cell: renderCell,
			network: renderNetwork,
			imei: renderImei,
			settings: renderSettings,
			sms: renderSms
		};

		[
			[ 'esim', 'eSIM 卡', renderEsim ],
			[ 'info', 'Modem 信息', renderInfo ],
			[ 'cell', '小区与锁小区', renderCell ],
			[ 'network', '搜网与选网', renderNetwork ],
			[ 'imei', 'IMEI 管理', renderImei ],
			[ 'settings', '模组设置', renderSettings ],
			[ 'sms', '短信箱', renderSms ]
		].forEach(function(t) {
			var li = E('li', { 'class': 'cbi-tab-disabled' }, E('a', { 'href': '#', 'click': function(ev) { ev.preventDefault(); t[2](); } }, t[1]));
			li.dataset.tab = t[0];
			tabs.appendChild(li);
		});

		refreshStatusBar().then(function() {
			renderEsim();
		});
		return wrap;
	},
	handleSaveApply: null,
	handleSave: null,
	handleReset: null
});
