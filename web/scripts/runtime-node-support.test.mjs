import test from 'node:test';
import assert from 'node:assert/strict';
import {
  BRIDGE_CAPABILITIES_NEGOTIATION,
  BRIDGE_RUNTIME_REQUEST,
  isDiagnosticsVersionUnsupportedError,
  isPhoneNode,
  isRuntimeUnsupportedError,
  shouldAlertWhenOffline,
  supportsDesktopRuntime,
} from '../src/components/runtime/runtimeNodeSupport.ts';

test('isPhoneNode identifies Android and iOS case-insensitively', () => {
  assert.equal(isPhoneNode({ os: 'android' }), true);
  assert.equal(isPhoneNode({ os: 'Android' }), true);
  assert.equal(isPhoneNode({ os: 'ios' }), true);
  assert.equal(isPhoneNode({ os: 'darwin' }), false);
  assert.equal(isPhoneNode({ os: 'windows' }), false);
  assert.equal(isPhoneNode({ os: 'linux' }), false);
  assert.equal(isPhoneNode({}), false);
  assert.equal(isPhoneNode(null), false);
});

test('supportsDesktopRuntime prioritizes bridge capability negotiation and falls back on phone OS', () => {
  assert.equal(
    supportsDesktopRuntime({
      os: 'android',
      bridge_capabilities: [BRIDGE_CAPABILITIES_NEGOTIATION, 'bridge.artifact.read.v1'],
    }),
    false,
  );
  assert.equal(
    supportsDesktopRuntime({
      os: 'linux',
      bridge_capabilities: [BRIDGE_CAPABILITIES_NEGOTIATION],
    }),
    false,
  );
  assert.equal(
    supportsDesktopRuntime({
      os: 'darwin',
      bridge_capabilities: [BRIDGE_CAPABILITIES_NEGOTIATION, BRIDGE_RUNTIME_REQUEST],
    }),
    true,
  );
  // 未声明 bridge.capabilities.v1 的旧版桌面节点默认支持，手机系统则明确不支持。
  assert.equal(supportsDesktopRuntime({ os: 'windows', bridge_capabilities: [] }), true);
  assert.equal(supportsDesktopRuntime({ os: '', bridge_capabilities: [] }), true);
  assert.equal(supportsDesktopRuntime({ os: 'android', bridge_capabilities: [] }), false);
  assert.equal(supportsDesktopRuntime({ os: 'android' }), false);
});

test('shouldAlertWhenOffline ignores phone and narrow nodes while alerting enabled offline desktops', () => {
  assert.equal(
    shouldAlertWhenOffline({ enabled: true, online: false, os: 'darwin', bridge_capabilities: [] }),
    true,
  );
  assert.equal(
    shouldAlertWhenOffline({ enabled: true, online: true, os: 'darwin', bridge_capabilities: [] }),
    false,
  );
  assert.equal(
    shouldAlertWhenOffline({ enabled: false, online: false, os: 'darwin', bridge_capabilities: [] }),
    false,
  );
  assert.equal(
    shouldAlertWhenOffline({
      enabled: true,
      online: false,
      os: 'android',
      bridge_capabilities: [BRIDGE_CAPABILITIES_NEGOTIATION, 'bridge.artifact.read.v1'],
    }),
    false,
  );
  assert.equal(
    shouldAlertWhenOffline({
      enabled: true,
      online: false,
      os: 'android',
      bridge_capabilities: [],
    }),
    false,
  );
  assert.equal(
    shouldAlertWhenOffline({
      enabled: true,
      online: false,
      os: 'linux',
      bridge_capabilities: [BRIDGE_CAPABILITIES_NEGOTIATION],
    }),
    false,
  );
});

test('isRuntimeUnsupportedError distinguishes HTTP 501 unsupported from offline/server errors', () => {
  assert.equal(isRuntimeUnsupportedError({ status: 501, code: 'AGENTDOCK_RUNTIME_UNAVAILABLE' }), true);
  assert.equal(isRuntimeUnsupportedError({ status: 501, code: 'AGENTDOCK_DIAGNOSTICS_UNSUPPORTED' }), true);
  assert.equal(isRuntimeUnsupportedError({ status: 501, code: 'AGENTDOCK_HEALTH_UNSUPPORTED' }), true);
  assert.equal(isRuntimeUnsupportedError({ status: 503, code: 'AGENTDOCK_RUNTIME_UNREACHABLE' }), false);
  assert.equal(isRuntimeUnsupportedError({ status: 500, code: 'AGENTDOCK_RUNTIME_REQUEST_FAILED' }), false);
  assert.equal(isRuntimeUnsupportedError(new Error('network failed')), false);

  assert.equal(isDiagnosticsVersionUnsupportedError({ status: 501, code: 'AGENTDOCK_DIAGNOSTICS_UNSUPPORTED' }), true);
  assert.equal(isDiagnosticsVersionUnsupportedError({ status: 501, code: 'AGENTDOCK_RUNTIME_UNAVAILABLE' }), false);
});
