"""Run the Cloudflare dashboard and simulated devices on a loopback-only server."""
import argparse
import json
import math
import os
import shutil
import socket
import subprocess
import sys
import threading
import time
import urllib.error
import urllib.parse
import urllib.request
import uuid
from datetime import datetime, timezone
from pathlib import Path

from build_cloudflare_assets import ROOT, build

CLOUD = ROOT / 'infra/cloudflare'
STATE = ROOT / '.runtime/hardware-demo'
DEVICE = '/device/v1/station-001'
PASSWORD = 'ptit-demo-2026'
STATION_TOKEN = 'local-ptit-station'
PUMP_TOKEN = 'local-ptit-pump'
SCHEMAS = (
    'schema', 'auth', 'register', 'alerts', 'camera-requests', 'led',
    'automation', 'plant-health', 'telegram', 'telegram-pairing',
    'station-startups', 'telegram-recipients', 'observation-alerts',
    'pwa', 'mobile-push', 'spray-policy',
)
SCENARIOS = {
    'normal': (28.0, 72.0, 58.0, 1710, 1, 1),
    'hot-dry': (39.0, 49.0, 17.0, 2850, 0, 1),
    'humid': (28.5, 88.6, 76.0, 1150, 1, 1),
    'wet': (26.0, 86.0, 61.0, 1550, 0, 0),
}
FIELDS = ('temperature_c', 'air_humidity_pct', 'soil_moisture_pct',
          'soil_raw', 'light_do', 'rain_do')


def wrangler_command():
    npm = shutil.which('npx')
    if npm:
        return [npm, '--yes', 'wrangler@4.157.0']
    cache = Path(os.environ.get('LOCALAPPDATA', Path.home())) / 'npm-cache/_npx'
    for entry in cache.glob('*/node_modules/wrangler/bin/wrangler.js'):
        pkg = entry.parents[1] / 'package.json'
        if json.loads(pkg.read_text(encoding='utf-8'))['version'] == '4.157.0':
            return ['node', str(entry)]
    raise RuntimeError('Cần Node.js và npm/npx hoặc Wrangler 4.157.0 trong npm cache.')


class LocalWorker:
    def __init__(self, port):
        self.origin = f'http://localhost:{port}'
        self.port = port
        self.cookie = None
        self.process = None

    def request(self, path, method='GET', body=None, token=None, jpeg=None):
        headers = {}
        if token:
            headers['Authorization'] = f'Bearer {token}'
        elif self.cookie:
            headers['Cookie'] = self.cookie
        if method != 'GET':
            headers['X-Garden-Request'] = '1'
        if body is not None:
            headers['Content-Type'] = 'application/json'
        if jpeg is not None:
            headers['Content-Type'] = 'image/jpeg'
        data = jpeg if jpeg is not None else None if body is None else json.dumps(body).encode()
        request = urllib.request.Request(self.origin + path, data, headers, method=method)
        with urllib.request.urlopen(request, timeout=2.5) as response:
            if path == '/api/login':
                self.cookie = response.headers['Set-Cookie'].split(';')[0]
            content = response.read()
            if content and response.headers.get_content_type() == 'application/json':
                return json.loads(content)
            return None

    def _start(self, assets):
        config = {
            'name': 'ptit-garden-hardware-demo',
            'main': str(CLOUD / 'src/worker.js'),
            'compatibility_date': '2026-11-05',
            'compatibility_flags': ['nodejs_compat'],
            'assets': {
                'directory': str(assets), 'binding': 'ASSETS', 'run_worker_first': True,
                'html_handling': 'none',
            },
            'd1_databases': [{
                'binding': 'DB', 'database_name': 'ptit-garden-hardware-demo',
                'database_id': '00000000-0000-0000-0000-000000000001',
            }],
            'vars': {
                'APP_ORIGIN': self.origin,
                'DASHBOARD_PASSWORD': PASSWORD,
                'DASHBOARD_ACCOUNT_PEPPER': 'local-ptit-demo-only-account-pepper',
                'DEVICE_TOKEN': STATION_TOKEN,
                'PUMP_DEVICE_TOKEN': PUMP_TOKEN,
                'SPRAY_WATER_DEMO': '1',
                'IRRIGATION_RULES_ENABLED': '1',
            },
        }
        config_path = STATE / 'wrangler.json'
        config_path.write_text(json.dumps(config), encoding='utf-8')
        command = wrangler_command()
        arguments = ['--config', str(config_path), '--persist-to', str(STATE / 'd1')]
        environment = {**os.environ, 'CLOUDFLARE_INCLUDE_PROCESS_ENV': 'false',
                       'WRANGLER_SEND_METRICS': 'false'}
        if not (STATE / 'schema-ready').exists():
            schema = STATE / 'schema.sql'
            ddl = '\n'.join((CLOUD / f'{name}.sql').read_text(encoding='utf-8') for name in SCHEMAS)
            ddl += """
UPDATE observation_profile SET activated_at=0;
UPDATE observation_rules SET parameters=json_set(parameters,'$.hold_minutes',1)
  WHERE crop_id='guava' AND id='humid_environment';
"""
            schema.write_text(ddl, encoding='utf-8')
            subprocess.run(command + ['d1', 'execute', 'DB', '--local', '--file', str(schema)] + arguments,
                           cwd=CLOUD, env=environment, check=True, stdout=subprocess.DEVNULL)
            (STATE / 'schema-ready').touch()
        for migration in (
            'pump-water-safety', 'rain-do-active-low', 'rain-check-on-spray', 'pump-runtime-estimates', 'pump-legacy-runtime',
            'device-schedules', 'led-schedule-sync', 'retire-spray-schedules', 'spray-history-samples',
            'garden-irrigation', 'fruit-irrigation',
        ):
            marker = STATE / f'{migration}-ready'
            if not marker.exists():
                subprocess.run(command + ['d1', 'execute', 'DB', '--local', '--file',
                               str(CLOUD / f'{migration}.sql')] + arguments,
                               cwd=CLOUD, env=environment, check=True, stdout=subprocess.DEVNULL)
                marker.touch()
        log = STATE / 'worker.log'
        with log.open('w', encoding='utf-8') as output:
            self.process = subprocess.Popen(
                command + ['dev', '--local', '--test-scheduled', '--ip', '127.0.0.1',
                           '--port', str(self.port), '--show-interactive-dev-session', 'false'] + arguments,
                cwd=CLOUD, env=environment, stdout=output, stderr=subprocess.STDOUT)
        for _ in range(50):
            if self.process.poll() is not None:
                break
            try:
                self.request('/login')
                return
            except (OSError, urllib.error.URLError):
                time.sleep(0.25)
        raise RuntimeError(f'Worker không khởi động. Xem {log}')

    def __enter__(self):
        STATE.mkdir(parents=True, exist_ok=True)
        assets = Path(os.environ['LOCALAPPDATA']) / 'PTIT-Garden-Camera/spray-hardware-demo/dashboard-assets'
        build(assets)
        for name in ('login.html', 'index.html'):
            file = assets / name
            page = file.read_text(encoding='utf-8')
            banner = '<aside style="position:fixed;right:12px;bottom:12px;z-index:1000;padding:8px 12px;border-radius:8px;background:#1b5b44;color:#fff;pointer-events:none">Mô phỏng phần cứng · Dữ liệu mẫu</aside>'
            file.write_text(page.replace('</body>', banner + '\n</body>'), encoding='utf-8')
        try:
            self._start(assets)
        except BaseException:
            self.__exit__()
            raise
        return self

    def __exit__(self, *_):
        if self.process and self.process.poll() is None:
            self.process.terminate()
            self.process.wait(timeout=8)


class SimulatedDevices:
    def __init__(self, worker, scenario, *, virtual_pump=True):
        self.worker = worker
        self.scenario = scenario
        self.virtual_pump = virtual_pump
        self.stop = threading.Event()
        self.sample_index = 0
        self.run_id = None
        self.mode = None
        self.deadline = 0.0
        self.started = 0.0
        self.actual_on_ms = None
        self.reason = None
        self.rain_override = None
        self.state = 'idle'
        self.threads = []
        self.sample_image = (CLOUD / 'ai/demo/pl_01.jpg').read_bytes()

    def telemetry(self, age=0):
        measurements = dict(zip(FIELDS, SCENARIOS[self.scenario]))
        if self.rain_override is not None:
            measurements['rain_do'] = self.rain_override
        self.sample_index += 1
        measurements['temperature_c'] += round(math.sin(self.sample_index / 3) * 0.4, 1)
        measurements['air_humidity_pct'] += round(math.cos(self.sample_index / 4) * 0.8, 1)
        observed = datetime.fromtimestamp(time.time() - age, timezone.utc)
        payload = {
            'schema_version': 1, 'device_id': 'station-001', 'farm_id': 'farm-demo',
            'message_id': str(uuid.uuid4()), 'observed_at': observed.isoformat(timespec='milliseconds').replace('+00:00', 'Z'),
            'measurements': measurements, 'rssi_dbm': -55, 'rain_do_active_low': True,
        }
        self.worker.request(DEVICE + '/telemetry', 'POST', payload, token=STATION_TOKEN)

    def finish(self, state, reason=None):
        print(f'[Bơm ảo] {self.mode}: TẮT ({state})', flush=True)
        self.actual_on_ms = round((min(time.monotonic(), self.deadline) - self.started) * 1000)
        self.reason = reason
        self.state = state

    def poll_pump(self):
        if self.state == 'running' and time.monotonic() >= self.deadline:
            self.finish('completed')
        body = {'state': self.state}
        if self.run_id:
            body['id'] = self.run_id
        if self.actual_on_ms is not None:
            body['actual_on_ms'] = self.actual_on_ms
            if self.reason:
                body['reason_code'] = self.reason
        try:
            command = self.worker.request(DEVICE + '/pumps/poll', 'POST', body, token=PUMP_TOKEN)
        except (OSError, urllib.error.URLError):
            if self.state == 'running':
                self.finish('stopped', 'POLL_FAILED')
            raise
        if self.state == 'running':
            if time.monotonic() >= self.deadline:
                self.finish('completed')
            elif command['action'] != 'continue':
                self.finish('stopped', 'SERVER_STOP')
        elif self.run_id:
            if command['action'] == 'idle':
                self.run_id = None
                self.state = 'idle'
                self.actual_on_ms = None
                self.reason = None
        elif command['action'] == 'start':
            mode, duration = command['mode'], command['seconds']
            if mode not in {'irrigation', 'spray'} or type(duration) is not int or not 1 <= duration <= 30:
                return
            self.run_id, self.mode = command['id'], mode
            self.started = time.monotonic()
            self.deadline = self.started + duration
            self.state = 'running'
            print(f'[Bơm ảo] {mode}: BẬT {duration} giây', flush=True)

    def poll_camera(self):
        command = self.worker.request(DEVICE + '/camera/next', token=STATION_TOKEN)
        if command:
            self.worker.request(f"{DEVICE}/images/{command['id']}", 'PUT',
                                token=STATION_TOKEN, jpeg=self.sample_image)
            print('[Camera ảo] Đã trả ảnh JPEG mẫu cho lệnh chụp', flush=True)

    def loop(self, action, interval):
        while not self.stop.is_set():
            try:
                action()
            except (OSError, urllib.error.URLError) as error:
                print(f'[Mô phỏng] {action.__name__}: {error}', flush=True)
            self.stop.wait(interval)

    def __enter__(self):
        # Backfill just over one minute so the real humidity rule can generate a demo alert immediately.
        for age in (76, 38, 0):
            self.telemetry(age)
        self.worker.request('/__scheduled?' + urllib.parse.urlencode({'cron': '*/5 * * * *'}))
        loops = [(self.telemetry, 4), (self.poll_camera, 1)]
        if self.virtual_pump:
            loops.append((self.poll_pump, 0.4))
        for action, interval in loops:
            thread = threading.Thread(target=self.loop, args=(action, interval), daemon=True)
            thread.start()
            self.threads.append(thread)
        return self

    def __exit__(self, *_):
        self.stop.set()
        for thread in self.threads:
            thread.join(timeout=3)


def check_demo(worker, devices):
    def wait_for(read, label):
        for _ in range(45):
            result = read()
            if result:
                return result
            time.sleep(0.2)
        raise RuntimeError(f'Không thấy trạng thái thử nghiệm: {label}')

    def pump_state(mode, run_id, state):
        return any(run['id'] == run_id and run['state'] == state
                   for run in worker.request('/api/pumps')[mode])

    worker.request('/api/login', 'POST', {'username': 'garden', 'password': PASSWORD})
    overview = worker.request('/api/dashboard')
    assert overview['devices'][0]['online'] and overview['totals']['readings'] >= 3
    assert any(row['kind'] == 'climate' for row in worker.request('/api/alerts')['rows'])
    wait_for(lambda: worker.request('/api/pumps')['online'], 'bộ bơm trực tuyến')
    start = worker.request('/api/pumps/irrigation', 'POST', {'action': 'start', 'seconds': 3})
    run_id = start['irrigation'][0]['id']
    wait_for(lambda: pump_state('irrigation', run_id, 'running'), 'đang tưới')
    wait_for(lambda: pump_state('irrigation', run_id, 'completed'), 'tưới hoàn tất')
    worker.request('/api/pumps/water/calibration', 'POST', {
        'request_id': str(uuid.uuid4()), 'mode': 'spray', 'standard_ms': 5000,
        'samples_ml': [48, 50, 52], 'linear': True,
    })
    worker.request('/api/pumps/water/refill', 'POST', {
        'request_id': str(uuid.uuid4()), 'initial_ml': 500, 'low_ml': 50, 'shared': False,
    })
    start = worker.request('/api/pumps/spray', 'POST', {'action': 'start', 'seconds': 15, 'confirmed': True})
    run_id = start['spray'][0]['id']
    wait_for(lambda: pump_state('spray', run_id, 'running'), 'đang phun')
    devices.rain_override = 0
    devices.telemetry()
    wait_for(lambda: pump_state('spray', run_id, 'stopped'), 'phun đã dừng')
    run = next(run for run in worker.request('/api/pumps')['spray'] if run['id'] == run_id)
    assert run['reason_code'] == 'RAIN_WET' and run['device_outcome'] == 'stopped'
    assert 0 < run['actual_on_ms'] < 15000 and run['water_ml'] > 0
    try:
        worker.request('/api/pumps/spray', 'POST', {'action': 'start', 'seconds': 5, 'confirmed': True})
    except urllib.error.HTTPError as error:
        assert error.code == 409 and json.load(error)['code'] == 'RAIN_WET'
    else:
        raise AssertionError('Mẫu ướt đã cấp lệnh phun.')
    devices.rain_override = None
    devices.telemetry()
    queued = worker.request('/api/camera/requests', 'POST')
    request_id = queued['id']
    wait_for(lambda: worker.request(f'/api/camera/requests/{request_id}')['status'] == 'succeeded',
             'camera đã trả ảnh')
    print('ĐẠT: tưới hoàn tất, mưa dừng và chặn phun, có số đo relay và sổ nước, camera trả ảnh.', flush=True)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--port', type=int, default=8791)
    parser.add_argument('--scenario', choices=SCENARIOS, default='humid')
    parser.add_argument('--external-pump', action='store_true', help='Dùng firmware Wokwi thay cho bơm Python.')
    parser.add_argument('--verify', action='store_true', help='Chạy kiểm thử rồi tiếp tục phục vụ bản demo.')
    args = parser.parse_args()
    if args.verify and (args.external_pump or args.scenario != 'humid'):
        parser.error('--verify cần kịch bản humid và bơm Python.')
    with socket.socket() as connection:
        if connection.connect_ex(('127.0.0.1', args.port)) == 0:
            parser.error(f'Cổng {args.port} đang được sử dụng. Dừng phiên demo cũ trước.')
    with LocalWorker(args.port) as worker, SimulatedDevices(
        worker, args.scenario, virtual_pump=not args.external_pump,
    ) as devices:
        print(f'Mở {worker.origin}/login · Tài khoản garden · Mật khẩu {PASSWORD}', flush=True)
        if args.verify:
            check_demo(worker, devices)
        try:
            threading.Event().wait()
        except KeyboardInterrupt:
            pass


if __name__ == '__main__':
    if hasattr(sys.stdout, 'reconfigure'):
        sys.stdout.reconfigure(encoding='utf-8')
    main()
