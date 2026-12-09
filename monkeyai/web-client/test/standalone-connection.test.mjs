import assert from 'node:assert/strict'
import test from 'node:test'
import { deviceStatus, endpointStatus, standaloneReady } from '../src/lib/workspace-devices.ts'

const device = { deployment_mode: 'standalone', status: 'online', remote_access_state: 'enabled',
  execution_supported: true, protocols: { acp: [1, 2], runtime_api: [1] } }

test('列表和设备 ID 入口都接受有共同协议版本的在线设备', () => {
  assert.equal(endpointStatus(device), 'online')
  assert.equal(standaloneReady(device), true)
})

test('任一协议不兼容或未上报时，按 ID 不打开也不继续轮询', () => {
  for (const protocols of [{ acp: [2], runtime_api: [1] }, { acp: [1], runtime_api: [2] }, {}, undefined]) {
    const row = { ...device, protocols }
    assert.equal(deviceStatus(endpointStatus(row)), '版本不兼容')
    assert.throws(() => standaloneReady(row), { message: '版本不兼容' })
  }
})

test('暂时离线的设备继续等待，授权或远程访问不可用时立即停止', () => {
  for (const status of ['offline', 'connecting', 'updating']) assert.equal(standaloneReady({ ...device, status }), false)
  for (const changes of [{ status: 'auth_required' }, { status: 'offline', remote_access_state: 'revoked' }]) {
    assert.throws(() => standaloneReady({ ...device, ...changes }), /重新授权/)
  }
  assert.throws(() => standaloneReady({ ...device, remote_access_state: 'disabled' }), /未开启/)
  assert.throws(() => standaloneReady({ ...device, execution_supported: false }), /不支持/)
  assert.throws(() => standaloneReady({ ...device, deployment_mode: 'desktop_managed' }), /设备列表/)
})
