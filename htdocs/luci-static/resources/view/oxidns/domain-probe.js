'use strict';
'require view';
'require rpc';
'require ui';

/*
 * Domain probe - standalone page with two sub-tabs:
 *   1. Core-based probe  - `oxidns probe upstream` (RPC core_probe)
 *   2. dig-based probe   - BIND dig per transport (RPC upstream_probe)
 *
 * Self-contained: the master base does not ship styles.js / tabs.js / modal.js,
 * so styles are injected here and sub-tabs are handled locally. No top-level
 * navigation is injected; the LuCI native tab stays the only outer level.
 */

var callCoreProbe = rpc.declare({
	object: 'luci.oxidns',
	method: 'core_probe',
	params: [ 'qname', 'qtype', 'addr', 'dial_addr', 'bootstrap', 'outbound', 'timeout', 'limit' ],
	expect: {}
});

var callUpstreamProbe = rpc.declare({
	object: 'luci.oxidns',
	method: 'upstream_probe',
	params: [ 'qname', 'qtype' ],
	expect: {}
});

var PROBE_STATUS = {
	ok: _('Responded'),
	error: _('Failed'),
	unsupported: _('Not probeable')
};

var CORE_VERDICT = {
	reachable: _('Reachable'),
	unreachable: _('Unreachable'),
	supported: _('Supported'),
	unsupported: _('Unsupported'),
	unstable: _('Unstable'),
	inconclusive: _('Inconclusive'),
	not_applicable: _('Not applicable')
};

var BACKEND_ERRORS = {
	invalid_query: _('Enter a domain name and choose A or AAAA.'),
	temp_unavailable: _('The router could not create a temporary probe file.'),
	dependency_missing: _('A required probe command is missing.'),
	core_missing: _('The OxiDNS core is not installed.'),
	invalid_address: _('The upstream, dial, bootstrap or outbound value is invalid.'),
	config_unavailable: _('The configuration file could not be read.')
};

var CSS = [
	'.ox-dp{--dp-line:var(--border-color,#d0d7de);--dp-mute:var(--text-color,#444);' +
		'--dp-soft:var(--background-color-low,#f6f8fa);--dp-ok:#2f6b4f;--dp-bad:#a32d2d;--dp-warn:#9a5b00}',
	'.ox-dp *{box-sizing:border-box}',
	'.ox-dp .ox-dp-tabs{display:flex;gap:.35em;border-bottom:1px solid var(--dp-line);margin:0 0 1em}',
	'.ox-dp .ox-dp-tab{padding:.5em 1em;cursor:pointer;border:1px solid transparent;border-bottom:0;' +
		'background:transparent;color:var(--dp-mute);font-size:13px}',
	'.ox-dp .ox-dp-tab.ox-dp-tab--active{border-color:var(--dp-line);background:var(--dp-soft);' +
		'color:var(--text-color,#222);font-weight:600}',
	'.ox-dp .ox-dp-panel[hidden]{display:none}',
	'.ox-dp .ox-dp-grid{display:flex;flex-wrap:wrap;gap:1em;align-items:flex-start}',
	'.ox-dp .ox-dp-col{flex:1 1 320px;min-width:0}',
	'.ox-dp .ox-dp-col--side{flex:0 1 250px}',
	'.ox-dp .ox-dp-group{border:1px solid var(--dp-line);border-radius:6px;padding:.75em .9em;margin-bottom:.75em}',
	'.ox-dp .ox-dp-group h4{margin:0 0 .6em;font-size:12px;letter-spacing:.06em;text-transform:uppercase;color:var(--dp-mute)}',
	'.ox-dp .ox-dp-field{margin-bottom:.6em}',
	'.ox-dp .ox-dp-field label{display:block;font-size:12px;margin-bottom:.25em}',
	'.ox-dp .ox-dp-field small{display:block;color:var(--dp-mute);font-size:11px;margin-top:.2em}',
	'.ox-dp .cbi-input-text,.ox-dp .cbi-input-select{width:100%}',
	'.ox-dp .ox-dp-status{margin:.6em 0;min-height:1.2em;font-size:13px}',
	'.ox-dp .table td,.ox-dp .table th{padding:7px 8px;word-break:break-word}',
	'.ox-dp .ox-dp-meta{color:var(--dp-mute);font-size:12px;line-height:1.5}',
	'.ox-dp-modal-backdrop{position:fixed;inset:0;background:rgba(0,0,0,.45);z-index:1000;' +
		'display:flex;align-items:center;justify-content:center;padding:1.5em}',
	'.ox-dp-modal{background:var(--background-color,#fff);color:var(--text-color,#222);' +
		'border-radius:8px;max-width:820px;width:100%;max-height:88vh;overflow:auto;box-shadow:0 10px 40px rgba(0,0,0,.3)}',
	'.ox-dp-modal__head{display:flex;justify-content:space-between;align-items:center;' +
		'padding:.9em 1.1em;border-bottom:1px solid var(--dp-line)}',
	'.ox-dp-modal__title{font-weight:600;font-size:14px}',
	'.ox-dp-modal__sub{color:var(--dp-mute);font-size:12px;margin-left:.6em}',
	'.ox-dp-modal__body{padding:1em 1.1em}',
	'.ox-dp-modal__section{margin:0 0 1em}',
	'.ox-dp-modal__section-title{font-size:12px;letter-spacing:.05em;text-transform:uppercase;' +
		'color:var(--dp-mute);margin:0 0 .5em}',
	'.ox-dp-modal__kv{display:flex;gap:.75em;padding:2px 0;font-size:12px}',
	'.ox-dp-modal__key{flex:0 0 170px;color:var(--dp-mute);font-family:monospace}',
	'.ox-dp-modal__mono{font-family:monospace;word-break:break-all;flex:1}',
	'.ox-dp-modal__raw{background:var(--dp-soft);padding:.75em;border-radius:5px;overflow:auto;' +
		'font-size:11px;max-height:300px}'
].join('');

var styleInjected = false;
function injectStyle() {
	if (styleInjected || document.getElementById('oxidns-dp-style'))
		return;
	styleInjected = true;
	var s = document.createElement('style');
	s.id = 'oxidns-dp-style';
	s.textContent = CSS;
	document.head.appendChild(s);
}

function backendMessage(err, fallback) {
	var code = err && err.code;
	if (code && BACKEND_ERRORS[code])
		return BACKEND_ERRORS[code];
	return fallback || _('Operation failed');
}

function byId(id) {
	return document.getElementById(id);
}

function probeValue(id) {
	var node = document.getElementById(id);
	return node && node.value ? node.value : '';
}

function probeText(id, value) {
	var node = document.getElementById(id);
	if (node)
		node.textContent = value || '';
}

function probeCell(text, style) {
	return E('div', { 'class': 'td left', 'style': style || null }, text || '');
}

/* ---------- detail dialog (self-contained) ---------- */

var activeDetail = null;
var FOCUSABLE = 'a[href],button:not([disabled]),input:not([disabled]),select:not([disabled]),[tabindex]:not([tabindex="-1"])';

function closeDetail() {
	if (!activeDetail)
		return;
	var d = activeDetail;
	activeDetail = null;
	if (d.keyHandler)
		document.removeEventListener('keydown', d.keyHandler, true);
	if (typeof d.prevOverflow === 'string')
		document.body.style.overflow = d.prevOverflow;
	if (d.prevFocus && d.prevFocus.focus && document.body.contains(d.prevFocus))
		d.prevFocus.focus();
	if (d.root.parentNode)
		d.root.parentNode.removeChild(d.root);
}

function openDetail(title, subtitle, content, trigger) {
	closeDetail();
	var titleId = 'oxidns-dp-detail-title';
	var closeButton = E('button', {
		'type': 'button',
		'class': 'btn cbi-button cbi-button-neutral',
		'click': function(ev) { ev.preventDefault(); closeDetail(); }
	}, _('Close'));
	var dialog = E('div', {
		'class': 'ox-dp-modal',
		'role': 'dialog',
		'aria-modal': 'true',
		'aria-labelledby': titleId,
		'tabindex': '-1'
	}, [
		E('div', { 'class': 'ox-dp-modal__head' }, [
			E('div', { 'class': 'ox-dp-modal__title' }, [
				E('span', { 'id': titleId }, title),
				E('span', { 'class': 'ox-dp-modal__sub' }, subtitle || '')
			]),
			closeButton
		]),
		E('div', { 'class': 'ox-dp-modal__body' }, content)
	]);
	var backdrop = E('div', {
		'class': 'ox-dp-modal-backdrop',
		'click': function(ev) { if (ev.target === backdrop) closeDetail(); }
	}, dialog);
	var keyHandler = function(ev) {
		if (!activeDetail)
			return;
		if (ev.key === 'Escape' || ev.keyCode === 27) {
			ev.preventDefault(); ev.stopPropagation(); closeDetail(); return;
		}
		if (ev.key !== 'Tab')
			return;
		var nodes = Array.prototype.slice.call(dialog.querySelectorAll(FOCUSABLE)).filter(function(n) {
			return n.offsetParent !== null || n === document.activeElement;
		});
		if (!nodes.length) { ev.preventDefault(); dialog.focus(); return; }
		var first = nodes[0], last = nodes[nodes.length - 1];
		if (!dialog.contains(document.activeElement)) {
			ev.preventDefault(); (ev.shiftKey ? last : first).focus();
		}
		else if (ev.shiftKey && document.activeElement === first) {
			ev.preventDefault(); last.focus();
		}
		else if (!ev.shiftKey && document.activeElement === last) {
			ev.preventDefault(); first.focus();
		}
	};
	activeDetail = {
		root: backdrop, keyHandler: keyHandler,
		prevFocus: trigger, prevOverflow: document.body.style.overflow
	};
	document.body.style.overflow = 'hidden';
	document.addEventListener('keydown', keyHandler, true);
	document.body.appendChild(backdrop);
	closeButton.focus();
}

function detailBuilder(title) {
	var out = [];
	var current = null;
	function append(node) { if (current) current.appendChild(node); else out.push(node); }
	function section(t) {
		current = E('section', { 'class': 'ox-dp-modal__section' }, [
			E('h5', { 'class': 'ox-dp-modal__section-title' }, t)
		]);
		out.push(current);
	}
	function kv(label, value) {
		if (value === null || value === undefined || value === '')
			return;
		append(E('div', { 'class': 'ox-dp-modal__kv' }, [
			E('span', { 'class': 'ox-dp-modal__key' }, label),
			E('span', { 'class': 'ox-dp-modal__mono' }, String(value))
		]));
	}
	return { out: out, append: append, section: section, kv: kv };
}

function coreDetailContent(item) {
	var b = detailBuilder();
	var rep = item.report && typeof item.report === 'object' ? item.report : {};
	function str(v) { return (v === null || v === undefined) ? '' : String(v); }
	function flag(v) { return (v === null || v === undefined) ? '' : (v ? 'true' : 'false'); }
	function joinList(v) { return Array.isArray(v) ? v.join(', ') : ((v === null || v === undefined) ? '' : String(v)); }
	function resultLines(stage) {
		var list = (stage && Array.isArray(stage.results)) ? stage.results : [];
		list.forEach(function(r, i) {
			var parts = [
				'index=' + str(r.index), 'qname=' + str(r.query_name),
				'qid=' + str(r.query_id), 'ok=' + str(r.ok),
				'latency=' + str(r.latency_ms) + 'ms',
				'rcode=' + str(r.rcode), 'answers=' + str(r.answer_count),
				'error_kind=' + str(r.error_kind), 'error=' + str(r.error)
			];
			b.append(E('div', { 'class': 'ox-dp-modal__mono' }, '#%s %s'.format(i + 1, parts.join(' · '))));
		});
		b.kv('errors', joinList(stage && stage.errors));
	}

	b.section(_('Summary'));
	b.kv('status', item.status);
	b.kv('forwarder', item.tag);
	b.kv('address', item.addr);
	b.kv('protocol', item.protocol);
	b.kv('server_name', item.server_name);
	b.kv('port', item.port);
	b.kv('resolved_ip', item.resolved_ip);
	b.kv('resolution_source', item.resolution_source);
	b.kv('serial_verdict', item.serial_verdict);
	b.kv('pipeline_verdict', item.pipeline_verdict);
	b.kv('rcode', item.rcode);
	b.kv('answer_count', item.answer_count);
	b.kv('answer_ips', joinList(item.answer_ips));
	b.kv('latency_ms', item.latency_ms);
	b.kv('pipeline_latency_ms', item.pipeline_latency_ms);
	b.kv('detail', item.detail);

	b.section(_('Connection'));
	b.kv('dial_addr', item.dial_addr);
	b.kv('bootstrap', item.bootstrap);
	b.kv('outbound', item.outbound);
	if (item.fallback_dial)
		b.kv(_('Fallback'), _('Timed out with dial_addr %s; retried without the pinned IP.').format(item.fallback_dial));

	var target = rep.target || {};
	b.section(_('Target'));
	b.kv('address', target.address || item.addr);
	b.kv('protocol', target.protocol || item.protocol);
	b.kv('resolved_ip', target.resolved_ip || item.resolved_ip);
	b.kv('resolution_source', target.resolution_source || item.resolution_source);
	b.kv('uses_bootstrap', flag(target.uses_bootstrap));
	b.kv('resolution_error', target.resolution_error);

	var serial = rep.serial || {};
	b.section(_('Serial baseline'));
	b.kv('verdict', serial.verdict || item.serial_verdict);
	b.kv('total_queries', str(serial.total_queries));
	b.kv('success_count', str(serial.success_count));
	b.kv('failure_count', str(serial.failure_count));
	b.kv('average_latency_ms', str(serial.average_latency_ms));
	resultLines(serial);

	var pipe = rep.pipeline || {};
	b.section(_('Pipeline probe'));
	b.kv('verdict', pipe.verdict || item.pipeline_verdict);
	b.kv('applicable', flag(pipe.applicable));
	b.kv('total_queries', str(pipe.total_queries));
	b.kv('success_count', str(pipe.success_count));
	b.kv('timeout_count', str(pipe.timeout_count));
	b.kv('mismatch_count', str(pipe.mismatch_count));
	b.kv('average_latency_ms', str(pipe.average_latency_ms));
	resultLines(pipe);

	b.section(_('Core recommendation'));
	b.kv('recommendation', rep.recommendation || item.recommendation);
	b.section(_('Raw report'));
	b.append(E('pre', { 'class': 'ox-dp-modal__raw' }, JSON.stringify(rep, null, 2)));
	return b.out;
}

function digDetailContent(item) {
	var b = detailBuilder();
	b.section(_('Upstream'));
	b.kv('forwarder', item.tag);
	b.kv('address', item.addr);
	b.kv('scheme', item.scheme);
	b.kv('host', item.host);
	b.kv('port', item.port);
	b.kv('bootstrap', item.bootstrap);
	b.kv('dial_addr', item.dial_addr);
	b.kv('via', item.via);
	b.section(_('Response'));
	b.kv('state', PROBE_STATUS[item.status] || item.status);
	b.kv('rcode', item.rcode);
	b.kv('answer', item.answer);
	b.kv('ttl', item.ttl);
	b.kv('latency_ms', item.latency_ms);
	b.kv('detail', item.detail);
	b.section(_('Raw dig output'));
	b.append(E('pre', { 'class': 'ox-dp-modal__raw' }, item.raw || '—'));
	return b.out;
}

/* ---------- core-based probe ---------- */

function coreVerdict(value) { return CORE_VERDICT[value] || value || ''; }

function renderCoreProbeResults(result) {
	var host = byId('oxidns-dp-core-results');
	if (!host)
		return;
	host.textContent = '';
	if (!result || result.ok === false) {
		probeText('oxidns-dp-core-status', backendMessage(result, _('Core probe failed')));
		return;
	}
	if (!result.upstreams || !result.upstreams.length) {
		probeText('oxidns-dp-core-status', _('No upstream servers were found in config.yaml.'));
		return;
	}
	var summary = _('Probed %s upstreams with the core (%s / %s).').format(
		String(result.total || result.upstreams.length), result.qname, result.qtype);
	if (result.truncated)
		summary += ' ' + _('Only the first %s are shown.').format(String(result.limit || 12));
	probeText('oxidns-dp-core-status', summary);

	var rows = [E('div', { 'class': 'tr cbi-section-table-titles' }, [
		probeCell(_('Forwarder')), probeCell(_('Upstream')), probeCell(_('Protocol')),
		probeCell(_('Serial')), probeCell(_('Pipeline')), probeCell(_('Rcode/Answers')),
		probeCell(_('Resolved IP')), probeCell(_('Answer IP')), probeCell(_('Latency')),
		probeCell(_('Recommendation')), probeCell('')
	])];
	result.upstreams.forEach(function(item) {
		var color = item.status === 'ok' ? 'var(--dp-ok)'
			: item.status === 'error' ? 'var(--dp-bad)' : 'var(--dp-warn)';
		var pipeline = coreVerdict(item.pipeline_verdict);
		if (item.pipeline_success && item.pipeline_total)
			pipeline += ' (%s/%s)'.format(item.pipeline_success, item.pipeline_total);
		var rcode = item.rcode || '';
		if (item.answer_count)
			rcode = (rcode ? rcode + ' / ' : '') + item.answer_count;
		var resolved = item.resolved_ip || '';
		if (item.resolution_source)
			resolved += ' (' + item.resolution_source + ')';
		var ips = item.answer_ips || [];
		var answer = ips.length ? ips.slice(0, 2).join(', ') +
			(ips.length > 2 ? ' (+%s)'.format(ips.length - 2) : '') : '—';
		var latency = item.latency_ms ? '%s ms'.format(item.latency_ms) : '';
		if (item.pipeline_latency_ms)
			latency = (latency ? latency + ' / ' : '') + '%s ms'.format(item.pipeline_latency_ms);
		var detail = item.detail || item.recommendation || '';
		if (item.pipeline_timeouts && item.pipeline_timeouts !== '0')
			detail = (detail ? detail + '; ' : '') + _('%s pipeline timeouts').format(item.pipeline_timeouts);
		if (item.pipeline_mismatches && item.pipeline_mismatches !== '0')
			detail = (detail ? detail + '; ' : '') + _('%s pipeline mismatches').format(item.pipeline_mismatches);
		rows.push(E('div', { 'class': 'tr' }, [
			probeCell(item.tag || ''), probeCell(item.addr || ''), probeCell(item.protocol || ''),
			probeCell(coreVerdict(item.serial_verdict), 'color: ' + color),
			probeCell(pipeline), probeCell(rcode), probeCell(resolved), probeCell(answer),
			probeCell(latency), probeCell(detail),
			probeCell(E('button', {
				'type': 'button', 'class': 'btn cbi-button',
				'click': function(ev) {
					ev.preventDefault();
					openDetail(_('Core probe details'), item.tag || item.addr || '',
						coreDetailContent(item), ev.currentTarget);
				}
			}, _('Details')))
		]));
	});
	host.appendChild(E('div', { 'class': 'table cbi-section-table' }, rows));
}

function runCoreProbe() {
	probeText('oxidns-dp-core-status', _('Probing with the core...'));
	var host = byId('oxidns-dp-core-results');
	if (host)
		host.textContent = '';
	return Promise.resolve(callCoreProbe(
		probeValue('oxidns-dp-core-qname') || 'example.com',
		probeValue('oxidns-dp-core-qtype') || 'A',
		probeValue('oxidns-dp-core-addr'),
		probeValue('oxidns-dp-core-dial'),
		probeValue('oxidns-dp-core-bootstrap'),
		probeValue('oxidns-dp-core-outbound'),
		probeValue('oxidns-dp-core-timeout') || '5s',
		Number(probeValue('oxidns-dp-core-limit')) || 12
	)).then(renderCoreProbeResults).catch(function(err) {
		renderCoreProbeResults({ ok: false, code: err && err.code });
	});
}

/* ---------- dig-based probe ---------- */

function renderUpstreamProbeResults(result) {
	var host = byId('oxidns-dp-dig-results');
	if (!host)
		return;
	host.textContent = '';
	if (!result || result.ok === false) {
		probeText('oxidns-dp-dig-status', backendMessage(result, _('Upstream probe failed')));
		return;
	}
	if (!result.upstreams || !result.upstreams.length) {
		probeText('oxidns-dp-dig-status', _('No upstream servers were found in config.yaml.'));
		return;
	}
	var summary = _('Probed %s upstreams for %s %s').format(
		String(result.total || result.upstreams.length), result.qname, result.qtype);
	if (result.truncated)
		summary += ' ' + _('Only the first 12 are shown.');
	probeText('oxidns-dp-dig-status', summary);

	var rows = [E('div', { 'class': 'tr cbi-section-table-titles' }, [
		probeCell(_('Forwarder')), probeCell(_('Upstream')), probeCell(_('State')),
		probeCell(_('Response')), probeCell(_('TTL')), probeCell(_('Latency')),
		probeCell(_('Detail')), probeCell('')
	])];
	result.upstreams.forEach(function(item) {
		var color = item.status === 'ok' ? 'var(--dp-ok)'
			: item.status === 'error' ? 'var(--dp-bad)' : 'var(--dp-warn)';
		var answer = item.answer || item.rcode || '';
		var latency = item.latency_ms ? '%s ms'.format(item.latency_ms) : '';
		rows.push(E('div', { 'class': 'tr' }, [
			probeCell(item.tag || ''), probeCell(item.addr || ''),
			probeCell(PROBE_STATUS[item.status] || item.status, 'color: ' + color),
			probeCell(answer), probeCell(item.ttl || ''), probeCell(latency),
			probeCell(item.detail || ''),
			probeCell(E('button', {
				'type': 'button', 'class': 'btn cbi-button',
				'click': function(ev) {
					ev.preventDefault();
					openDetail(_('Upstream probe details'), item.tag || item.addr || '',
						digDetailContent(item), ev.currentTarget);
				}
			}, _('Details')))
		]));
	});
	host.appendChild(E('div', { 'class': 'table cbi-section-table' }, rows));
}

function runUpstreamProbe() {
	probeText('oxidns-dp-dig-status', _('Probing upstreams...'));
	var host = byId('oxidns-dp-dig-results');
	if (host)
		host.textContent = '';
	return Promise.resolve(callUpstreamProbe(
		probeValue('oxidns-dp-dig-qname') || 'example.com',
		probeValue('oxidns-dp-dig-qtype') || 'A'
	)).then(renderUpstreamProbeResults).catch(function(err) {
		renderUpstreamProbeResults({ ok: false, code: err && err.code });
	});
}

/* ---------- form helpers ---------- */

function probeInput(id, value, placeholder) {
	var attrs = { 'id': id, 'class': 'cbi-input-text', 'type': 'text' };
	if (value)
		attrs.value = value;
	if (placeholder)
		attrs.placeholder = placeholder;
	return E('input', attrs);
}

function probeSelect(id, options, selected) {
	return E('select', { 'id': id, 'class': 'cbi-input-select' }, options.map(function(opt) {
		var attrs = { 'value': opt[0] };
		if (opt[0] === selected)
			attrs.selected = 'selected';
		return E('option', attrs, opt[1]);
	}));
}

function probeField(id, label, control, hint, full) {
	var kids = [
		E('label', { 'for': id }, label),
		control
	];
	if (hint)
		kids.push(E('small', {}, hint));
	return E('div', {
		'class': 'ox-dp-field' + (full ? ' ox-dp-field--full' : '')
	}, kids);
}

function probeGroup(title, children) {
	return E('section', { 'class': 'ox-dp-group' }, [E('h4', {}, title)].concat(children));
}

function activateTab(which) {
	[ 'core', 'dig' ].forEach(function(name) {
		var pane = byId('oxidns-dp-pane-' + name);
		var tab = byId('oxidns-dp-tab-' + name);
		if (pane)
			pane.hidden = (name !== which);
		if (tab) {
			if (name === which)
				tab.classList.add('ox-dp-tab--active');
			else
				tab.classList.remove('ox-dp-tab--active');
		}
	});
	closeDetail();
}

return view.extend({
	load: function() {
		return Promise.resolve({ ok: true });
	},

	render: function() {
		injectStyle();

		var corePane = E('div', { 'id': 'oxidns-dp-pane-core', 'class': 'ox-dp-panel' }, [
			E('div', { 'class': 'cbi-map-descr' },
				_('Probe upstreams with the OxiDNS core. Serial and pipeline verdicts, resolved and answer IPs, RCODE, latency and the core recommendation are reported together.')),
			E('div', { 'class': 'cbi-section' }, [
				E('div', { 'class': 'ox-dp-grid' }, [
					E('div', { 'class': 'ox-dp-col' }, [
						probeGroup(_('Query'), [
							probeField('oxidns-dp-core-qname', _('Domain'),
								probeInput('oxidns-dp-core-qname', 'example.com')),
							probeField('oxidns-dp-core-qtype', _('Type'),
								probeSelect('oxidns-dp-core-qtype', [['A', 'A'], ['AAAA', 'AAAA']], 'A'))
						]),
						probeGroup(_('Probe target'), [
							probeField('oxidns-dp-core-addr', _('Upstream address'),
								probeInput('oxidns-dp-core-addr', null, _('Empty: probe every upstream in config.yaml')),
								_('Leave empty to probe every upstream in config.yaml.'), true)
						]),
						probeGroup(_('Connection'), [
							probeField('oxidns-dp-core-dial', _('Dial address (optional)'),
								probeInput('oxidns-dp-core-dial')),
							probeField('oxidns-dp-core-bootstrap', _('Bootstrap (optional)'),
								probeInput('oxidns-dp-core-bootstrap')),
							probeField('oxidns-dp-core-outbound', _('Outbound profile (optional)'),
								probeInput('oxidns-dp-core-outbound'),
								_('Overrides config.yaml for this run.'), true)
						])
					]),
					E('div', { 'class': 'ox-dp-col ox-dp-col--side' }, [
						probeGroup(_('Run settings'), [
							probeField('oxidns-dp-core-timeout', _('Query timeout'),
								probeSelect('oxidns-dp-core-timeout', [
									['2s', '2 s'], ['5s', '5 s'], ['10s', '10 s'], ['20s', '20 s']
								], '5s')),
							probeField('oxidns-dp-core-limit', _('Max upstreams'),
								probeSelect('oxidns-dp-core-limit', [['8', '8'], ['12', '12'], ['24', '24']], '12')),
							E('button', {
								'id': 'oxidns-dp-core-run',
								'type': 'button',
								'class': 'btn cbi-button cbi-button-action',
								'click': function(ev) { ev.preventDefault(); return runCoreProbe(); }
							}, _('Run core probe'))
						]),
						E('p', { 'class': 'ox-dp-meta' },
							_('Reports serial and pipeline verdicts, answer IPs, RCODE, latency and the core recommendation.'))
					])
				]),
				E('div', { 'id': 'oxidns-dp-core-status', 'class': 'ox-dp-status', 'aria-live': 'polite' }),
				E('div', { 'id': 'oxidns-dp-core-results' })
			])
		]);

		var digPane = E('div', { 'id': 'oxidns-dp-pane-dig', 'class': 'ox-dp-panel', 'hidden': 'hidden' }, [
			E('div', { 'class': 'cbi-map-descr' },
				_('Read every forward upstream from config.yaml and query it directly. UDP, TCP, DoT and DoH show answers, TTL and latency; DoQ and DoH3 are probed by the OxiDNS core itself, which reports the verdict, answer count and latency.')),
			E('div', { 'class': 'cbi-section' }, [
				E('div', { 'class': 'ox-dp-grid' }, [
					E('div', { 'class': 'ox-dp-col' }, [
						probeGroup(_('Query'), [
							probeField('oxidns-dp-dig-qname', _('Domain'),
								probeInput('oxidns-dp-dig-qname', 'example.com')),
							probeField('oxidns-dp-dig-qtype', _('Type'),
								probeSelect('oxidns-dp-dig-qtype', [['A', 'A'], ['AAAA', 'AAAA']], 'A'))
						])
					]),
					E('div', { 'class': 'ox-dp-col ox-dp-col--side' }, [
						probeGroup(_('Run settings'), [
							E('button', {
								'id': 'oxidns-dp-dig-run',
								'type': 'button',
								'class': 'btn cbi-button cbi-button-action',
								'click': function(ev) { ev.preventDefault(); return runUpstreamProbe(); }
							}, _('Probe upstreams')),
							E('p', { 'class': 'ox-dp-meta' },
								_('Reads the forward upstreams from config.yaml and queries each one directly.'))
						])
					])
				]),
				E('div', { 'id': 'oxidns-dp-dig-status', 'class': 'ox-dp-status', 'aria-live': 'polite' }),
				E('div', { 'id': 'oxidns-dp-dig-results' })
			])
		]);

		return E('div', { 'class': 'cbi-map ox-dp' }, [
			E('h2', {}, _('Domain probe')),
			E('div', { 'class': 'ox-dp-tabs' }, [
				E('button', {
					'id': 'oxidns-dp-tab-core', 'type': 'button',
					'class': 'ox-dp-tab ox-dp-tab--active',
					'click': function(ev) { ev.preventDefault(); activateTab('core'); }
				}, _('Core-based probe')),
				E('button', {
					'id': 'oxidns-dp-tab-dig', 'type': 'button',
					'class': 'ox-dp-tab',
					'click': function(ev) { ev.preventDefault(); activateTab('dig'); }
				}, _('dig-based probe'))
			]),
			corePane,
			digPane
		]);
	},

	handleSaveApply: null,
	handleSave: null
});
