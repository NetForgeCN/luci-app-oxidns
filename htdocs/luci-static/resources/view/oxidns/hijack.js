'use strict';
'require view';
'require rpc';
'require ui';
'require poll';

/*
 * DNS hijack - standalone page (no sub-tabs).
 *
 * Redirect LAN :53 queries (TCP/UDP, IPv4/IPv6) to the local OxiDNS
 * listener through fw4 firewall redirects. The target port is read from
 * config.yaml in automatic mode or pinned manually.
 */

var callHijackGet = rpc.declare({
	object: 'luci.oxidns',
	method: 'hijack_get',
	expect: {}
});

var callHijackSave = rpc.declare({
	object: 'luci.oxidns',
	method: 'hijack_save',
	params: [ 'enabled', 'port_mode', 'port' ],
	expect: {}
});

var callStatus = rpc.declare({
	object: 'luci.oxidns',
	method: 'status',
	expect: {}
});

var BACKEND_ERRORS = {
	invalid_port_mode: _('The port mode must be automatic or manual.'),
	invalid_hijack_port: _('The hijack port must be a number between 1 and 65535.'),
	no_dns_listen: _('No usable DNS listener port was found.'),
	hijack_save_failed: _('Failed to save the DNS hijack settings.'),
	hijack_write_failed: _('Failed to write the firewall redirect.'),
	uci_unavailable: _('The UCI command is not available.')
};

var hijackState = {};
var statusState = {};
var dirty = false;

function backendMessage(err, fallback) {
	var code = err && err.code;
	if (code && BACKEND_ERRORS[code])
		return BACKEND_ERRORS[code];
	return fallback || _('Operation failed');
}

function valueOrDash(value) {
	if (value === null || value === undefined || value === '')
		return '-';
	return value;
}

function setNodeContent(node, value) {
	if (!node)
		return;

	while (node.firstChild)
		node.removeChild(node.firstChild);

	if (value && value.nodeType)
		node.appendChild(value);
	else
		node.textContent = valueOrDash(value);
}

function renderRow(label, value, id) {
	var attrs = { 'class': 'td left' };
	if (id)
		attrs.id = id;

	return E('div', { 'class': 'tr' }, [
		E('div', { 'class': 'td left', 'style': 'width: 240px' }, label),
		E('div', attrs, valueOrDash(value))
	]);
}

function statusBadge(text, good) {
	return E('span', {
		'class': good ? 'label label-success' : 'label label-warning'
	}, text);
}

function hijackStatusBadge(hijack) {
	return hijack && hijack.enabled ? statusBadge(_('Enabled'), true) : statusBadge(_('Disabled'), false);
}

/* Live listener status is read from /proc/net on the backend, so a saved-but-
 * unapplied config, a stopped service or a bind failure shows here instead of
 * a reassuring "Enabled". Only meaningful while the hijack is enabled. */
function listenerBadge(hijack) {
	if (!hijack || !hijack.enabled)
		return valueOrDash(null);

	var info = hijack.listening || {};
	switch (info.state) {
	case 'listening':
		return statusBadge(_('Listening (UDP + TCP)'), true);
	case 'partial':
		return statusBadge(_('Partial (one protocol)'), false);
	case 'not_listening':
		return statusBadge(_('Not listening - LAN DNS may fail'), false);
	default:
		return statusBadge(_('Unknown'), false);
	}
}

function coreInstalled(status) {
	return !!(status && status.core && status.core.installed);
}

function hijackPortText(hijack) {
	var source = (hijack && hijack.port_mode === 'manual') ? _('manual') : _('from config.yaml');

	if (!hijack || (hijack.udp_port == null && hijack.tcp_port == null))
		return _('No target port available (source: %s).').format(source);

	if (hijack.udp_port != null && hijack.udp_port === hijack.tcp_port)
		return _('%s, %s').format(source, _('port %s (TCP/UDP)').format(hijack.udp_port));

	return _('%s, %s').format(source, _('UDP port %s, TCP port %s').format(
		hijack.udp_port == null ? '-' : hijack.udp_port,
		hijack.tcp_port == null ? '-' : hijack.tcp_port));
}

function hijackSelectedMode() {
	var box = document.querySelector('input[name="oxidns-hijack-port-mode"]:checked');
	return (box && box.value === 'manual') ? 'manual' : 'auto';
}

function hijackPortInput() {
	return document.getElementById('oxidns-hijack-port');
}

function syncHijackPortInput() {
	var input = hijackPortInput();
	var description = document.getElementById('oxidns-hijack-port-description');
	var manual = hijackSelectedMode() === 'manual';

	if (input)
		input.disabled = !manual;

	if (description)
		description.textContent = manual
			? _('Enter a port number between 1 and 65535.')
			: _('The port is read from config.yaml automatically.');

	markDirty();
}

function markDirty() {
	if (dirty)
		return;

	dirty = true;
	var hint = document.getElementById('oxidns-hijack-dirty');
	if (hint)
		hint.style.display = 'block';
}

function clearDirty() {
	dirty = false;

	var hint = document.getElementById('oxidns-hijack-dirty');
	if (hint)
		hint.style.display = 'none';
}

function setHijackStatus(message, danger) {
	var node = document.getElementById('oxidns-hijack-status');
	if (!node)
		return;

	node.textContent = message || '';
	node.className = danger ? 'alert-message error' : 'alert-message info';
}

function showRefreshError(message) {
	var node = document.getElementById('oxidns-hijack-error');
	if (!node)
		return;

	node.textContent = message || '';
	node.style.display = message ? 'block' : 'none';
}

function isMounted() {
	return !!document.getElementById('oxidns-hijack-section');
}

/* Polling only updates read-only fields. Once the user changes any control,
 * enabled / port mode / radio / port input stop being overwritten by remote
 * results until Apply or Cancel. */
function applyHijackState(hijack, force) {
	hijack = hijack || {};

	if (!force && !dirty) {
		var box = document.getElementById('oxidns-hijack-enabled');
		if (box)
			box.checked = !!hijack.enabled;

		var mode = (hijack.port_mode === 'manual') ? 'manual' : 'auto';
		var autoBox = document.getElementById('oxidns-hijack-mode-auto');
		var manualBox = document.getElementById('oxidns-hijack-mode-manual');
		if (autoBox)
			autoBox.checked = (mode === 'auto');
		if (manualBox)
			manualBox.checked = (mode === 'manual');

		var input = hijackPortInput();
		if (input) {
			if (document.activeElement !== input) {
				var value = hijack.manual_port;
				if (value == null && hijack.udp_port != null)
					value = hijack.udp_port;
				input.value = (value == null) ? '' : String(value);
			}
			input.disabled = (mode !== 'manual');
		}

		var description = document.getElementById('oxidns-hijack-port-description');
		if (description)
			description.textContent = (mode === 'manual')
				? _('Enter a port number between 1 and 65535.')
				: _('The port is read from config.yaml automatically.');
	}

	setNodeContent(document.getElementById('oxidns-hijack-ports'), hijackPortText(hijack));
	setNodeContent(document.getElementById('oxidns-hijack-sections'), (hijack.sections || []).join(', '));
	setNodeContent(document.getElementById('oxidns-hijack-listener'), listenerBadge(hijack));
}

function updateHijackControls() {
	var node = document.getElementById('oxidns-hijack-core-hint');
	if (!node)
		return;

	if (coreInstalled(statusState)) {
		node.style.display = 'none';
		return;
	}

	node.style.display = 'block';
	node.textContent = _('Install the OxiDNS core before DNS hijack can redirect to a local listener.');
}

function refreshAll() {
	if (!isMounted())
		return Promise.resolve();

	return Promise.all([
		L.resolveDefault(callHijackGet(), null),
		L.resolveDefault(callStatus(), null)
	]).then(function(results) {
		var hijack = results[0];
		var status = results[1];

		if (hijack && hijack.ok !== false) {
			hijackState = hijack;
			applyHijackState(hijackState, false);
		}
		if (status && status.ok !== false) {
			statusState = status;
			updateHijackControls();
		}
		showRefreshError('');
	}).catch(function(err) {
		showRefreshError(backendMessage(err, _('Could not refresh DNS hijack status.')));
	});
}

function cancelChanges() {
	clearDirty();
	applyHijackState(hijackState, true);
	setHijackStatus(_('Unsaved DNS hijack changes discarded.'), false);
}

function saveHijack() {
	var box = document.getElementById('oxidns-hijack-enabled');
	var enabled = !!(box && box.checked);
	var mode = hijackSelectedMode();
	var input = hijackPortInput();
	var port = input ? String(input.value || '').trim() : '';
	var portNumber = 0;

	if (mode === 'manual') {
		portNumber = parseInt(port, 10);
		if (!/^[0-9]+$/.test(port) || portNumber < 1 || portNumber > 65535) {
			setHijackStatus(_('Enter a port number between 1 and 65535.'), true);
			return Promise.resolve();
		}
	}

	showRefreshError('');
	ui.showModal(_('OxiDNS'), [ E('p', {}, _('Applying DNS hijack...')) ]);

	return L.resolveDefault(callHijackSave(enabled, mode, portNumber), null).then(function(result) {
		ui.hideModal();
		if (!result || result.ok === false) {
			setHijackStatus(backendMessage(result, _('Failed to apply DNS hijack')), true);
			return refreshAll();
		}

		hijackState = result;
		applyHijackState(result, true);
		clearDirty();

		if (result.warn === 'firewall_reload_failed') {
			setHijackStatus(_('Rules were written, but the firewall reload failed. The rules take effect on the next firewall reload or reboot.'), true);
			return;
		}
		if (result.enabled && result.listening && result.listening.state === 'not_listening') {
			setHijackStatus(_('Hijack rules are active, but OxiDNS is not listening on the target port. LAN DNS resolution may fail until the service is started.'), true);
			return;
		}
		setHijackStatus(result.enabled
			? _('DNS hijack enabled. LAN port 53 requests are redirected to OxiDNS.')
			: _('DNS hijack disabled.'), false);
	}).catch(function(err) {
		ui.hideModal();
		setHijackStatus(backendMessage(err, _('Failed to apply DNS hijack')), true);
		return refreshAll();
	});
}

return view.extend({
	load: function() {
		return Promise.all([
			L.resolveDefault(callHijackGet(), null),
			L.resolveDefault(callStatus(), null)
		]).then(function(results) {
			return {
				hijack: results[0] || {},
				status: results[1] || {}
			};
		});
	},

	render: function(data) {
		var hijack = (data && data.hijack) || {};
		var status = (data && data.status) || {};

		hijackState = hijack;
		statusState = status;
		dirty = false;

		poll.add(refreshAll, 5);

		return E('div', { 'class': 'cbi-map' }, [
			E('h2', {}, _('DNS Hijack')),
			E('div', { 'class': 'cbi-map-descr' },
				_('Redirect LAN DNS queries on port 53 to the local OxiDNS listener.')),

			E('div', { 'class': 'cbi-section', 'id': 'oxidns-hijack-section' }, [
				E('h3', {}, _('Status')),
				E('div', {
					'id': 'oxidns-hijack-core-hint',
					'class': 'alert-message warning',
					'style': 'display: none; margin-bottom: .5em;'
				}),
				E('div', {
					'id': 'oxidns-hijack-error',
					'class': 'alert-message error',
					'style': 'display: none; margin-bottom: .5em;'
				}),
				E('div', {
					'id': 'oxidns-hijack-dirty',
					'class': 'alert-message warning',
					'style': 'display: none; margin-bottom: .5em;'
				}, _('You have unsaved changes. Remote updates are paused until you Apply or Cancel.')),
				E('div', { 'class': 'table cbi-section-table' }, [
					renderRow(_('Status'), hijackStatusBadge(hijack)),
					renderRow(_('DNS listener'), listenerBadge(hijack), 'oxidns-hijack-listener'),
					renderRow(_('Target ports'), '-', 'oxidns-hijack-ports'),
					renderRow(_('Active firewall sections'), '-', 'oxidns-hijack-sections')
				])
			]),

			E('div', { 'class': 'cbi-section' }, [
				E('h3', {}, _('Configuration')),
				E('div', { 'style': 'margin: .5em 0;' }, [
					E('label', { 'style': 'display: block; margin: .35em 0;' }, [
						E('input', {
							'id': 'oxidns-hijack-mode-auto',
							'type': 'radio',
							'name': 'oxidns-hijack-port-mode',
							'value': 'auto',
							'checked': (hijack.port_mode === 'manual') ? null : 'checked',
							'style': 'margin-right: .5em;',
							'change': syncHijackPortInput
						}),
						_('Read the port from config.yaml automatically')
					]),
					E('label', { 'style': 'display: block; margin: .35em 0;' }, [
						E('input', {
							'id': 'oxidns-hijack-mode-manual',
							'type': 'radio',
							'name': 'oxidns-hijack-port-mode',
							'value': 'manual',
							'checked': (hijack.port_mode === 'manual') ? 'checked' : null,
							'style': 'margin-right: .5em;',
							'change': syncHijackPortInput
						}),
						_('Use a manual port'),
						' ',
						E('input', {
							'id': 'oxidns-hijack-port',
							'type': 'text',
							'inputmode': 'numeric',
							'placeholder': _('5353'),
							'value': (hijack.manual_port != null) ? String(hijack.manual_port) : '',
							'disabled': (hijack.port_mode === 'manual') ? null : 'disabled',
							'style': 'width: 6em; margin-left: .4em;',
							'input': markDirty
						})
					]),
					E('div', {
						'id': 'oxidns-hijack-port-description',
						'class': 'cbi-value-description',
						'style': 'margin-top: .35em;'
					}, (hijack.port_mode === 'manual')
						? _('Enter a port number between 1 and 65535.')
						: _('The port is read from config.yaml automatically.'))
				]),
				E('label', { 'style': 'display: block; margin: .5em 0;' }, [
					E('input', {
						'id': 'oxidns-hijack-enabled',
						'type': 'checkbox',
						'checked': hijack.enabled ? 'checked' : null,
						'style': 'margin-right: .5em;',
						'change': markDirty
					}),
					_('Enable DNS hijack')
				]),
				E('div', {
					'class': 'cbi-button-row',
					'style': 'display: flex; flex-wrap: wrap; gap: .5em;'
				}, [
					E('button', {
						'id': 'oxidns-hijack-apply',
						'type': 'button',
						'class': 'btn cbi-button cbi-button-positive',
						'click': function(ev) {
							ev.preventDefault();
							return saveHijack();
						}
					}, _('Apply')),
					E('button', {
						'id': 'oxidns-hijack-cancel',
						'type': 'button',
						'class': 'btn cbi-button cbi-button-neutral',
						'click': function(ev) {
							ev.preventDefault();
							return cancelChanges();
						}
					}, _('Cancel'))
				]),
				E('div', { 'id': 'oxidns-hijack-status', 'style': 'margin-top: 1em;' })
			])
		]);
	},

	handleSaveApply: null,
	handleSave: null,
	handleReset: null
});
