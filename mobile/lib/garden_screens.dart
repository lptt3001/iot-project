import 'dart:async';
import 'dart:typed_data';

import 'package:material_ui/material_ui.dart';

import 'garden_api.dart';
import 'irrigation_panel.dart';

String errorText(Object error) => error is GardenException
    ? error.message
    : 'Có lỗi xảy ra. Vui lòng thử lại.';

String timeLabel(Object? value) {
  final timestamp = value is num
      ? DateTime.fromMillisecondsSinceEpoch(value.toInt())
      : value is String
      ? DateTime.tryParse(value)?.toLocal()
      : null;
  if (timestamp == null) return 'Chưa có dữ liệu';
  String pad(int number) => number.toString().padLeft(2, '0');
  return '${pad(timestamp.hour)}:${pad(timestamp.minute)} · '
      '${pad(timestamp.day)}/${pad(timestamp.month)}/${timestamp.year}';
}

const _runReasons = {
  'RAIN_WET': 'Cảm biến mưa ướt',
  'RAIN_STALE': 'Số đo mưa đã cũ',
  'RAIN_UNKNOWN': 'Chưa có số đo mưa hợp lệ',
  'LOCAL_RAIN': 'Trạm phát hiện cảm biến mưa ướt',
  'POLL_FAILED': 'Trạm mất kết nối',
  'TIMER_ERROR': 'Lỗi hẹn giờ trên trạm',
  'OPERATOR_STOP': 'Người vận hành yêu cầu dừng',
  'CROP_CHANGED': 'Đã chuyển hồ sơ cây của trạm',
  'AUTOMATIC_DISABLED': 'Đã tắt phun tự động',
  'DEMO_DISABLED': 'Phun nước thử chưa được mở',
  'SCHEDULE_MISSED': 'Đã quá thời gian chờ',
  'PUMP_OFFLINE': 'Bộ bơm ngoại tuyến',
  'PUMP_BUSY': 'Bộ bơm đang bận',
  'QUEUE_EXPIRED': 'Thiết bị chưa nhận lệnh',
  'DEVICE_UNCONFIRMED': 'Mất xác nhận từ thiết bị',
};
const _activeRunStates = {'queued', 'claimed', 'running', 'stopping'};

String _runLabel(Json run, Object? state) => switch (state) {
  'queued' => 'Chờ giao lệnh',
  'claimed' => 'Đã giao lệnh',
  'running' => 'Thiết bị báo đang chạy',
  'stopping' => 'Đã yêu cầu dừng · Đang chờ xác nhận',
  'stopped' when run['device_outcome'] == 'stopped' =>
    'Thiết bị xác nhận đã dừng',
  'stopped' when run['water_ml'] == 0 => 'Đã hủy trước khi giao',
  'stopped' => 'Đã dừng',
  'completed' => 'Thiết bị xác nhận hoàn thành',
  'expired' when run['device_outcome'] == 'completed' =>
    'Hết hạn · Xác nhận muộn: hoàn thành',
  'expired' when run['device_outcome'] == 'stopped' =>
    'Hết hạn · Xác nhận muộn: đã dừng',
  'expired' when run['claimed_at'] != null => 'Mất xác nhận từ thiết bị',
  'expired' => 'Hết hạn',
  _ => 'Đang chờ',
};

String _runDetail(Json run, Object? state, {required bool waterTracked}) {
  final reasons = {
    _runReasons[run['reason_code']],
    _runReasons[run['device_reason_code']],
  }.whereType<String>();
  return [
    if (run['stop_requested_at'] != null)
      'Yêu cầu dừng lúc ${timeLabel(run['stop_requested_at'])}',
    ...reasons,
    if (run['actual_on_ms'] case final num ms)
      'Relay bật $ms ms'
    else if (run['observed_on_ms'] case final num ms when ms > 0)
      'Đã ghi ${(ms / 1000).toStringAsFixed(1)} giây chạy',
    if (waterTracked)
      if (run['water_ml'] case final num ml)
        '${ml.toStringAsFixed(1)} mL'
      else if (run['estimated_water_ml'] case final num ml)
        'Đã trừ tạm ${ml.toStringAsFixed(1)} mL'
      else if (!_activeRunStates.contains(state))
        'Chưa trừ nước vì thiếu thời gian chạy hoặc hiệu chuẩn',
  ].join(' · ');
}

String _waterSummary(Json water) {
  final ml = water['remaining_ml'];
  final runs = water['remaining_runs'];
  if (ml is! num || runs is! int) {
    return 'Chưa đủ dữ liệu. Cần ghi lần châm và hiệu chuẩn phun.';
  }
  return [
    'Còn khoảng ${ml.toStringAsFixed(1)} mL · $runs lượt chuẩn',
    if (water['needs_reconciliation'] == true)
      'Cần đối chiếu lượng nước của lượt chưa rõ',
    if (water['low'] == true) 'Sắp hết nước',
  ].join('\n');
}

Future<bool?> _confirmSafeSpray(
  BuildContext context, {
  required String action,
}) {
  var safe = false;
  return showDialog<bool>(
    context: context,
    builder: (dialog) => StatefulBuilder(
      builder: (context, setState) => AlertDialog(
        scrollable: true,
        title: const Text('Xác nhận khu vực phun an toàn'),
        content: Column(
          mainAxisSize: MainAxisSize.min,
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            const Text(
              'Kiểm tra bình nước sạch và đưa người, vật nuôi ra khỏi vùng phun.',
            ),
            CheckboxListTile(
              contentPadding: EdgeInsets.zero,
              controlAffinity: ListTileControlAffinity.leading,
              title: const Text(
                'Tôi đã kiểm tra và xác nhận khu vực phun an toàn.',
              ),
              value: safe,
              onChanged: (value) => setState(() => safe = value == true),
            ),
          ],
        ),
        actions: [
          TextButton(
            onPressed: () => Navigator.pop(dialog, false),
            child: const Text('Hủy'),
          ),
          FilledButton(
            onPressed: safe ? () => Navigator.pop(dialog, true) : null,
            child: Text(action),
          ),
        ],
      ),
    ),
  );
}

class ErrorPanel extends StatelessWidget {
  const ErrorPanel({super.key, required this.message, required this.retry});
  final String message;
  final VoidCallback retry;

  @override
  Widget build(BuildContext context) => Padding(
    padding: const EdgeInsets.all(20),
    child: Column(
      mainAxisSize: MainAxisSize.min,
      children: [
        Text(message, textAlign: TextAlign.center),
        const SizedBox(height: 8),
        OutlinedButton(onPressed: retry, child: const Text('Thử lại')),
      ],
    ),
  );
}

class LoginScreen extends StatefulWidget {
  const LoginScreen({super.key, required this.signIn});
  final Future<void> Function(String username, String password) signIn;

  @override
  State<LoginScreen> createState() => _LoginScreenState();
}

class _LoginScreenState extends State<LoginScreen> {
  final _username = TextEditingController();
  final _password = TextEditingController();
  String? _error;
  bool _busy = false;
  bool _obscure = true;

  Future<void> _submit() async {
    if (_busy) return;
    final username = _username.text.trim();
    final password = _password.text;
    if (username.isEmpty || password.isEmpty) {
      setState(() => _error = 'Nhập tên đăng nhập và mật khẩu.');
      return;
    }
    setState(() {
      _busy = true;
      _error = null;
    });
    try {
      await widget.signIn(username, password);
    } catch (error) {
      if (mounted) setState(() => _error = errorText(error));
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  @override
  void dispose() {
    _username.dispose();
    _password.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) => Scaffold(
    body: SafeArea(
      child: Center(
        child: SingleChildScrollView(
          padding: const EdgeInsets.all(24),
          child: ConstrainedBox(
            constraints: const BoxConstraints(maxWidth: 420),
            child: AutofillGroup(
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.stretch,
                children: [
                  Icon(
                    Icons.eco_outlined,
                    size: 52,
                    color: Theme.of(context).colorScheme.primary,
                  ),
                  const SizedBox(height: 12),
                  Text(
                    'PTIT Garden',
                    textAlign: TextAlign.center,
                    style: Theme.of(context).textTheme.headlineMedium,
                  ),
                  const SizedBox(height: 28),
                  TextField(
                    controller: _username,
                    enabled: !_busy,
                    autofillHints: const [AutofillHints.username],
                    textInputAction: TextInputAction.next,
                    decoration: const InputDecoration(
                      labelText: 'Tên đăng nhập',
                      border: OutlineInputBorder(),
                    ),
                  ),
                  const SizedBox(height: 12),
                  TextField(
                    controller: _password,
                    enabled: !_busy,
                    obscureText: _obscure,
                    autofillHints: const [AutofillHints.password],
                    onSubmitted: (_) => _submit(),
                    decoration: InputDecoration(
                      labelText: 'Mật khẩu',
                      border: const OutlineInputBorder(),
                      suffixIcon: IconButton(
                        icon: Icon(
                          _obscure ? Icons.visibility : Icons.visibility_off,
                        ),
                        tooltip: _obscure ? 'Hiện mật khẩu' : 'Ẩn mật khẩu',
                        onPressed: () => setState(() => _obscure = !_obscure),
                      ),
                    ),
                  ),
                  if (_error case final error?) ...[
                    const SizedBox(height: 8),
                    Text(
                      error,
                      style: TextStyle(
                        color: Theme.of(context).colorScheme.error,
                      ),
                    ),
                  ],
                  const SizedBox(height: 18),
                  FilledButton(
                    onPressed: _busy ? null : _submit,
                    child: Text(_busy ? 'Đang đăng nhập…' : 'Đăng nhập'),
                  ),
                ],
              ),
            ),
          ),
        ),
      ),
    ),
  );
}

class Overview extends StatefulWidget {
  const Overview({
    super.key,
    required this.api,
    required this.initial,
    required this.showAlert,
    required this.pushPanel,
  });
  final GardenApi api;
  final Json initial;
  final ValueChanged<String> showAlert;
  final Widget pushPanel;

  @override
  State<Overview> createState() => _OverviewState();
}

class _OverviewState extends State<Overview> {
  late Json _data = widget.initial;
  String? _error;

  @override
  void initState() {
    super.initState();
    unawaited(_reload());
  }

  Future<void> _reload() async {
    try {
      final data = await widget.api.get('/api/dashboard');
      if (mounted) {
        setState(() {
          _data = data;
          _error = null;
        });
      }
    } catch (error) {
      if (mounted) setState(() => _error = errorText(error));
    }
  }

  @override
  Widget build(BuildContext context) {
    final station = rows(_data['devices']).firstOrNull ?? {};
    final stats = object(_data['totals']);
    final account = object(_data['account']);
    final alerts = rows(_data['alerts']);
    final measurements = [
      ('Nhiệt độ', station['temperature_c'], '°C'),
      ('Độ ẩm không khí', station['air_humidity_pct'], '%'),
      ('Độ ẩm đất', station['soil_moisture_pct'], '%'),
      ('ADC đất', station['soil_raw'], ''),
    ];
    return RefreshIndicator(
      onRefresh: _reload,
      child: ListView(
        physics: const AlwaysScrollableScrollPhysics(),
        padding: const EdgeInsets.all(16),
        children: [
          if (_error case final error?)
            ErrorPanel(message: error, retry: _reload),
          Text(
            object(_data['farm'])['name']?.toString() ?? 'PTIT Garden',
            style: Theme.of(context).textTheme.headlineSmall,
          ),
          Text(
            '${account['username'] ?? ''} · ${account['role'] == 'admin' ? 'Quản trị viên' : 'Thành viên'}',
          ),
          const SizedBox(height: 12),
          Card(
            child: ListTile(
              leading: Icon(
                station['online'] == true ? Icons.sensors : Icons.sensors_off,
              ),
              title: Text(
                '${station['name'] ?? 'Trạm 01'} · ${station['online'] == true ? 'Đang kết nối' : 'Ngoại tuyến'}',
              ),
              subtitle: Text(timeLabel(station['observed_at'])),
            ),
          ),
          for (final (label, value, unit) in measurements)
            ListTile(
              title: Text(label),
              trailing: Text(value == null ? '—' : '$value $unit'.trim()),
            ),
          ListTile(
            leading: const Icon(Icons.warning_amber),
            title: const Text('Cảnh báo chưa xác nhận'),
            trailing: Text(
              '${stats['open_alerts'] ?? 0}${stats['open_alerts_truncated'] == true ? '+' : ''}',
            ),
          ),
          if (alerts.isNotEmpty) ...[
            const Divider(),
            Text(
              'Cảnh báo gần đây',
              style: Theme.of(context).textTheme.titleMedium,
            ),
            for (final alert in alerts)
              AlertTile(alert: alert, showAlert: widget.showAlert),
          ],
          widget.pushPanel,
        ],
      ),
    );
  }
}

class AlertTile extends StatelessWidget {
  const AlertTile({super.key, required this.alert, required this.showAlert});
  final Json alert;
  final ValueChanged<String> showAlert;

  @override
  Widget build(BuildContext context) => ListTile(
    leading: const Icon(Icons.warning_amber),
    title: Text(alert['title']?.toString() ?? 'Cảnh báo'),
    subtitle: Text(timeLabel(alert['triggered_at'])),
    trailing: const Icon(Icons.chevron_right),
    onTap: alert['id'] is String
        ? () => showAlert(alert['id'] as String)
        : null,
  );
}

class AlertList extends StatefulWidget {
  const AlertList({super.key, required this.api, required this.showAlert});
  final GardenApi api;
  final ValueChanged<String> showAlert;

  @override
  State<AlertList> createState() => _AlertListState();
}

class _AlertListState extends State<AlertList> {
  static const _limit = 30;
  List<Json> _alerts = [];
  String _filter = 'all';
  String? _error;
  bool _busy = false;
  int _total = 0;
  int _request = 0;

  @override
  void initState() {
    super.initState();
    unawaited(_load());
  }

  Future<void> _load({bool more = false}) async {
    final request = ++_request;
    setState(() {
      _busy = true;
      _error = null;
    });
    try {
      final data = await widget.api.get(
        '/api/alerts',
        query: {
          'state': _filter,
          'limit': '$_limit',
          'offset': '${more ? _alerts.length : 0}',
        },
      );
      if (!mounted || request != _request) return;
      setState(() {
        final fetched = rows(data['rows']);
        _alerts = more ? [..._alerts, ...fetched] : fetched;
        _total = data['total'] as int? ?? _alerts.length;
      });
    } catch (error) {
      if (mounted && request == _request) {
        setState(() => _error = errorText(error));
      }
    } finally {
      if (mounted && request == _request) setState(() => _busy = false);
    }
  }

  @override
  Widget build(BuildContext context) => RefreshIndicator(
    onRefresh: _load,
    child: ListView(
      physics: const AlwaysScrollableScrollPhysics(),
      padding: const EdgeInsets.all(16),
      children: [
        Wrap(
          spacing: 8,
          children: [
            for (final (value, label) in [
              ('all', 'Tất cả'),
              ('open', 'Chưa xác nhận'),
              ('ack', 'Đã xác nhận'),
            ])
              ChoiceChip(
                label: Text(label),
                selected: _filter == value,
                onSelected: (_) {
                  if (_filter == value) return;
                  setState(() {
                    _filter = value;
                    _alerts = [];
                    _total = 0;
                  });
                  unawaited(_load());
                },
              ),
          ],
        ),
        if (_error case final error?) ErrorPanel(message: error, retry: _load),
        if (!_busy && _error == null && _alerts.isEmpty)
          const ListTile(title: Text('Không có cảnh báo trong mục này.')),
        for (final alert in _alerts)
          AlertTile(alert: alert, showAlert: widget.showAlert),
        if (_busy) const LinearProgressIndicator(),
        if (!_busy && _error == null && _alerts.length < _total)
          OutlinedButton(
            onPressed: () => _load(more: true),
            child: const Text('Tải thêm'),
          ),
      ],
    ),
  );
}

class AlertDetail extends StatefulWidget {
  const AlertDetail({
    super.key,
    required this.api,
    required this.id,
    this.initialDecision,
  });
  final GardenApi api;
  final String id;
  final String? initialDecision;

  @override
  State<AlertDetail> createState() => _AlertDetailState();
}

class _AlertDetailState extends State<AlertDetail> {
  late Future<Json> _alert = _load();
  var _busy = false;
  var _handledInitial = false;
  String get _sprayPath =>
      '/api/alerts/${Uri.encodeComponent(widget.id)}/spray';

  Future<Json> _load() async {
    final alert = await widget.api.get(
      '/api/alerts/${Uri.encodeComponent(widget.id)}',
    );
    if (alert['kind'] == 'pest') {
      final Json spray;
      try {
        spray = await widget.api.get(_sprayPath);
      } on GardenException catch (error) {
        if (error.status == 404) return alert;
        rethrow;
      }
      alert['spray'] = spray;
      if (spray['image_id'] case final String imageId) {
        try {
          alert['image'] = await widget.api.image(imageId);
        } catch (_) {
          // The alert can still be read if the photo has been removed.
        }
      }
    }
    return alert;
  }

  Future<void> _decide(String decision) async {
    if (_busy) return;
    setState(() => _busy = true);
    final approve = decision == 'approve';
    try {
      final confirmed = approve
          ? await _confirmSafeSpray(context, action: 'Duyệt phun')
          : await showDialog<bool>(
              context: context,
              builder: (dialog) => AlertDialog(
                title: const Text('Từ chối phun?'),
                content: const Text('Quyết định sẽ được lưu vào cảnh báo này.'),
                actions: [
                  TextButton(
                    onPressed: () => Navigator.pop(dialog, false),
                    child: const Text('Hủy'),
                  ),
                  FilledButton(
                    onPressed: () => Navigator.pop(dialog, true),
                    child: const Text('Xác nhận từ chối'),
                  ),
                ],
              ),
            );
      if (!mounted || confirmed != true) return;
      await widget.api.json(
        'POST',
        _sprayPath,
        body: {'decision': decision, if (approve) 'water_confirmed': true},
      );
      if (mounted) setState(() => _alert = _load());
    } catch (error) {
      if (mounted) {
        ScaffoldMessenger.of(context)
            .showSnackBar(SnackBar(content: Text(errorText(error))));
        setState(() => _alert = _load());
      }
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  @override
  Widget build(BuildContext context) => Scaffold(
    appBar: AppBar(title: const Text('Chi tiết cảnh báo')),
    body: FutureBuilder<Json>(
      future: _alert,
      builder: (context, snapshot) {
        if (snapshot.connectionState != ConnectionState.done) {
          return const Center(child: CircularProgressIndicator());
        }
        if (snapshot.hasError) {
          return Center(
            child: ErrorPanel(
              message: errorText(snapshot.error!),
              retry: () => setState(() => _alert = _load()),
            ),
          );
        }
        final alert = snapshot.requireData;
        final spray = object(alert['spray']);
        final decision = spray['decision'];
        final canDecide = spray['can_manage'] == true && decision == null;
        final eligible = spray['eligible'] == 1;
        final guard = object(spray['spray_guard']);
        final guardReason = guard['detail'];
        final skippedReason = _runReasons[spray['automatic_block_reason']];
        final canApprove =
            eligible &&
            spray['spray_demo_available'] == true &&
            guard['allows_start'] == true;
        final runState = spray['run_state'];
        final runDetail = _runDetail(spray, runState, waterTracked: true);
        final selected = widget.initialDecision;
        if (!_handledInitial && selected != null) {
          _handledInitial = true;
          if (canDecide && (selected == 'reject' || canApprove)) {
            WidgetsBinding.instance.addPostFrameCallback((_) {
              if (mounted) unawaited(_decide(selected));
            });
          }
        }
        return ListView(
          padding: const EdgeInsets.all(20),
          children: [
            Text(
              alert['title']?.toString() ?? 'Cảnh báo',
              style: Theme.of(context).textTheme.headlineSmall,
            ),
            const SizedBox(height: 8),
            Text(timeLabel(alert['triggered_at'])),
            const SizedBox(height: 16),
            SelectableText(
              alert['message']?.toString() ?? 'Không có nội dung.',
            ),
            if (alert['image'] case final Uint8List bytes)
              Padding(
                padding: const EdgeInsets.only(top: 16),
                child: Image.memory(
                  bytes,
                  fit: BoxFit.contain,
                  semanticLabel: 'Ảnh của cảnh báo',
                ),
              ),
            if (spray.isNotEmpty) ...[
              const SizedBox(height: 16),
              Text(switch (decision) {
                'approved' => 'Đã chấp nhận phun thử',
                'rejected' => 'Đã từ chối phun',
                'automatic' => 'Đã tạo lệnh phun tự động',
                _ =>
                  eligible
                      ? 'Đang chờ quyết định'
                      : 'Cảnh báo đã hết thời hạn phun thử hoặc ảnh không còn.',
              }),
              if (spray['decided_by'] case final String actor)
                Text('$actor · ${timeLabel(spray['decided_at'])}'),
              if (runState != null) ...[
                Text(_runLabel(spray, runState)),
                if (runDetail.isNotEmpty) Text(runDetail),
                if (spray['run_id'] case final String runId)
                  Text('Mã lượt $runId'),
              ],
              if (canDecide && guardReason is String) Text(guardReason),
              if (canDecide &&
                  guard['allows_start'] == true &&
                  spray['spray_demo_available'] != true)
                const Text('Máy chủ chưa mở phun nước thử.'),
              if (decision == null && skippedReason != null)
                Text('Đã bỏ qua phun tự động · $skippedReason'),
              if (canDecide)
                Wrap(
                  spacing: 8,
                  children: [
                    FilledButton(
                      onPressed: _busy || !canApprove
                          ? null
                          : () => _decide('approve'),
                      child: const Text('Chấp nhận phun'),
                    ),
                    OutlinedButton(
                      onPressed: _busy ? null : () => _decide('reject'),
                      child: const Text('Từ chối phun'),
                    ),
                  ],
                ),
              if (runState != null || canDecide)
                OutlinedButton(
                  onPressed: _busy
                      ? null
                      : () => setState(() => _alert = _load()),
                  child: const Text('Cập nhật trạng thái'),
                ),
            ],
          ],
        );
      },
    ),
  );
}

class SprayAutomation extends StatefulWidget {
  const SprayAutomation({super.key, required this.api});
  final GardenApi api;

  @override
  State<SprayAutomation> createState() => _SprayAutomationState();
}

class _SprayAutomationState extends State<SprayAutomation> {
  static const _path = '/api/spray/settings';
  late Future<Json> _settings = widget.api.get(_path);
  var _saving = false;

  Future<void> _setAutomatic(bool enabled, Json config) async {
    if (_saving) return;
    setState(() => _saving = true);
    try {
      if (enabled) {
        final confirmed = await showDialog<bool>(
          context: context,
          builder: (dialog) => AlertDialog(
            title: const Text('Bật phun nước tự động?'),
            content: Text(
              'Chỉ dùng nước sạch. Bộ phun chạy ${config['seconds']} giây khi có cảnh báo sâu hại mới đủ điều kiện. Khoảng nghỉ tối thiểu ${config['cooldown_minutes']} phút.',
            ),
            actions: [
              TextButton(
                onPressed: () => Navigator.pop(dialog, false),
                child: const Text('Hủy'),
              ),
              FilledButton(
                onPressed: () => Navigator.pop(dialog, true),
                child: const Text('Bật tự động'),
              ),
            ],
          ),
        );
        if (confirmed != true || !mounted) return;
      }
      final result = await widget.api.json(
        'PUT',
        _path,
        body: {'automatic': enabled, if (enabled) 'water_confirmed': true},
      );
      if (mounted) setState(() => _settings = Future.value(result));
    } catch (error) {
      if (mounted) {
        ScaffoldMessenger.of(context)
            .showSnackBar(SnackBar(content: Text(errorText(error))));
      }
    } finally {
      if (mounted) setState(() => _saving = false);
    }
  }

  @override
  Widget build(BuildContext context) => FutureBuilder<Json>(
    future: _settings,
    builder: (context, snapshot) {
      if (snapshot.hasError) {
        if (snapshot.error case GardenException(status: 404)) {
          return const SizedBox.shrink();
        }
        return ErrorPanel(
          message: errorText(snapshot.error!),
          retry: () => setState(() => _settings = widget.api.get(_path)),
        );
      }
      if (!snapshot.hasData) return const LinearProgressIndicator();
      final config = snapshot.requireData;
      final enabled = config['automatic'] == true;
      final available = config['available'] == true;
      return Card(
        child: SwitchListTile(
          title: const Text('Phun nước tự động'),
          subtitle: Text(
            available
                ? 'Mỗi lượt ${config['seconds']} giây · Nghỉ tối thiểu ${config['cooldown_minutes']} phút'
                : 'Máy chủ chưa mở chế độ phun nước thử.',
          ),
          value: enabled,
          onChanged: _saving || (!available && !enabled)
              ? null
              : (value) => _setAutomatic(value, config),
        ),
      );
    },
  );
}

class PumpScreen extends StatefulWidget {
  const PumpScreen({
    super.key,
    required this.api,
    required this.spray,
    required this.isAdmin,
  });
  final GardenApi api;
  final bool spray;
  final bool isAdmin;

  @override
  State<PumpScreen> createState() => _PumpScreenState();
}

class _PumpScreenState extends State<PumpScreen> with WidgetsBindingObserver {
  final _seconds = TextEditingController(text: '5');
  Timer? _timer;
  Json? _data;
  Json? _schedule;
  String? _error;
  String? _scheduleError;
  bool _foreground = true;
  bool _loading = false;
  bool _sending = false;
  bool _confirming = false;
  bool _readingSchedule = false;
  bool _savingSchedule = false;
  bool _editingSchedule = false;
  int _commandRevision = 0;
  int _scheduleRevision = 0;
  String get _mode => widget.spray ? 'spray' : 'irrigation';

  @override
  void initState() {
    super.initState();
    WidgetsBinding.instance.addObserver(this);
    unawaited(_refresh());
    _timer = Timer.periodic(const Duration(seconds: 5), (timer) {
      if (!_foreground) return;
      unawaited(_reload());
      if (timer.tick.isEven) unawaited(_reloadSchedule());
    });
  }

  @override
  void didChangeAppLifecycleState(AppLifecycleState state) {
    _foreground = state == AppLifecycleState.resumed;
    if (_foreground) unawaited(_refresh());
  }

  Future<void> _refresh() async {
    await Future.wait([_reload(), _reloadSchedule()]);
  }

  Future<void> _reloadSchedule() async {
    if (!widget.spray || _readingSchedule || _savingSchedule) return;
    _readingSchedule = true;
    final revision = _scheduleRevision;
    try {
      final value = await widget.api.get('/api/schedules');
      if (mounted && revision == _scheduleRevision) {
        setState(() {
          _schedule = object(value['spray']);
          _scheduleError = null;
        });
      }
    } catch (error) {
      if (mounted && revision == _scheduleRevision) {
        setState(() => _scheduleError = errorText(error));
      }
    } finally {
      _readingSchedule = false;
    }
  }

  Future<void> _saveSchedule(Json request) async {
    if (_savingSchedule || !widget.isAdmin) return;
    _scheduleRevision++;
    setState(() => _savingSchedule = true);
    try {
      final value = await widget.api.json(
        'PUT',
        '/api/schedules/spray',
        body: request,
      );
      if (!mounted) return;
      setState(() {
        _schedule = object(value['spray']);
        _scheduleError = null;
      });
    } catch (error) {
      if (mounted) {
        ScaffoldMessenger.of(context)
            .showSnackBar(SnackBar(content: Text(errorText(error))));
      }
    } finally {
      if (mounted) {
        setState(() => _savingSchedule = false);
        unawaited(_reloadSchedule());
      }
    }
  }

  Future<void> _openScheduleForm() async {
    if (!widget.isAdmin || _editingSchedule || _savingSchedule) return;
    _editingSchedule = true;
    try {
      final request = await showDialog<Json>(
        context: context,
        builder: (_) => const _SprayScheduleForm(),
      );
      if (mounted && request != null) await _saveSchedule(request);
    } finally {
      _editingSchedule = false;
    }
  }

  Future<void> _reload() async {
    if (_loading || _sending) return;
    _loading = true;
    final revision = _commandRevision;
    try {
      final value = await widget.api.get('/api/pumps');
      if (mounted && !_sending && revision == _commandRevision) {
        setState(() {
          _data = value;
          _error = null;
        });
      }
    } catch (error) {
      if (mounted && !_sending && revision == _commandRevision) {
        setState(() => _error = errorText(error));
      }
    } finally {
      _loading = false;
    }
  }

  Future<void> _change(String action) async {
    if (_sending || _confirming || !widget.isAdmin) return;
    final seconds = int.tryParse(_seconds.text.trim());
    if (action == 'start') {
      if (seconds == null || seconds < 1 || seconds > 30) {
        ScaffoldMessenger.of(context).showSnackBar(
          const SnackBar(content: Text('Nhập thời lượng từ 1 đến 30 giây.')),
        );
        return;
      }
      if (widget.spray) {
        _confirming = true;
        final confirmed = await _confirmSafeSpray(
          context,
          action: 'Bật bơm phun',
        );
        _confirming = false;
        if (!mounted || confirmed != true) return;
      }
    }
    _commandRevision++;
    setState(() => _sending = true);
    try {
      final value = await widget.api.json(
        'POST',
        '/api/pumps/$_mode',
        body: {
          'action': action,
          if (action == 'start') 'seconds': seconds,
          if (action == 'start' && widget.spray) 'confirmed': true,
        },
      );
      if (mounted) {
        setState(() {
          _data = value;
          _error = null;
        });
      }
    } catch (error) {
      if (mounted) {
        ScaffoldMessenger.of(context)
            .showSnackBar(SnackBar(content: Text(errorText(error))));
      }
    } finally {
      if (mounted) setState(() => _sending = false);
    }
    if (mounted) unawaited(_reload());
  }

  @override
  void dispose() {
    WidgetsBinding.instance.removeObserver(this);
    _timer?.cancel();
    _seconds.dispose();
    super.dispose();
  }

  Widget _scheduleCard(BuildContext context, {required bool online}) {
    final schedule = _schedule;
    final id = schedule?['id'];
    final status = schedule?['status'];
    final reason =
        _runReasons[schedule?['device_reason_code'] ??
            schedule?['pump_reason'] ??
            schedule?['reason_code']];
    final state = switch (status) {
      'pending' => reason == null ? 'Đã đặt lịch' : 'Đang chờ thực hiện',
      'queued' =>
        schedule?['pump_state'] == null
            ? 'Chờ giao lệnh'
            : _runLabel({
                'device_outcome': schedule?['device_outcome'],
                'claimed_at': schedule?['claimed_at'],
              }, schedule?['pump_state']),
      'skipped' => 'Đã bỏ qua',
      'cancelled' => 'Đã hủy',
      _ => 'Đang cập nhật',
    };
    final scheduledAt = _vietnamDate(schedule?['run_at']);
    final retryUntil = _vietnamDate(schedule?['retry_until']);
    final canCancel = status == 'pending' && id is String;
    return Card(
      child: Padding(
        padding: const EdgeInsets.all(16),
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            Row(
              mainAxisAlignment: MainAxisAlignment.spaceBetween,
              children: [
                Text(
                  'Hẹn giờ phun',
                  style: Theme.of(context).textTheme.titleMedium,
                ),
                IconButton(
                  onPressed: _savingSchedule ? null : _reloadSchedule,
                  tooltip: 'Làm mới lịch phun',
                  icon: const Icon(Icons.refresh),
                ),
              ],
            ),
            if (scheduledAt != null) ...[
              Text(
                '${_formatScheduleDate(scheduledAt)} · Giờ Việt Nam',
                style: Theme.of(context).textTheme.titleLarge,
              ),
              Text('${schedule?['seconds']} giây · $state'),
              if (schedule?['actor'] case final String actor
                  when actor.isNotEmpty)
                Text('Do $actor đặt'),
              if (reason != null) Text(reason),
              if (status == 'pending' && reason != null && retryUntil != null)
                Text('Chờ đến ${_formatScheduleDate(retryUntil)}'),
            ] else if (_scheduleError == null)
              Text(
                schedule == null ? 'Đang đọc lịch phun…' : 'Chưa có lịch phun.',
              ),
            if (_scheduleError case final error?)
              Text('Chưa cập nhật được lịch · $error'),
            if (widget.isAdmin) ...[
              const SizedBox(height: 12),
              if (!online && _data != null)
                const Text('Lịch cần bộ bơm kết nối để thực hiện.'),
              if (canCancel)
                OutlinedButton(
                  onPressed: _savingSchedule
                      ? null
                      : () => _saveSchedule({'action': 'cancel', 'id': id}),
                  child: const Text('Hủy lịch phun'),
                )
              else
                FilledButton(
                  onPressed: _savingSchedule || schedule == null
                      ? null
                      : _openScheduleForm,
                  child: const Text('Đặt lịch phun'),
                ),
            ],
          ],
        ),
      ),
    );
  }

  @override
  Widget build(BuildContext context) {
    final history = rows(_data?[_mode]);
    final all = [...rows(_data?['irrigation']), ...rows(_data?['spray'])];
    final isActive = history.any(
      (run) => _activeRunStates.contains(run['state']),
    );
    final guard = object(_data?['spray_guard']);
    final rain = guard['rain_do'];
    final rainStatus =
        guard['detail']?.toString() ??
        (guard['allows_start'] == true
            ? 'Mẫu mưa mới nhất xác nhận khô.'
            : 'Chưa đọc được trạng thái mưa.');
    final water = object(_data?['water']);
    final waterTracked = widget.spray || object(water['refill'])['shared'] == 1;
    final canStart =
        _data?['online'] == true &&
        _error == null &&
        !all.any((run) => _activeRunStates.contains(run['state'])) &&
        (!widget.spray ||
            (guard['allows_start'] == true &&
                _data?['spray_demo_available'] == true));
    return RefreshIndicator(
      onRefresh: _refresh,
      child: ListView(
        physics: const AlwaysScrollableScrollPhysics(),
        padding: const EdgeInsets.all(16),
        children: [
          if (!widget.spray)
            IrrigationPanel(api: widget.api, isAdmin: widget.isAdmin),
          if (widget.spray)
            _scheduleCard(context, online: _data?['online'] == true),
          if (widget.spray && widget.isAdmin) SprayAutomation(api: widget.api),
          if (_error case final error?)
            ErrorPanel(message: error, retry: _reload),
          if (_data == null && _error == null) const LinearProgressIndicator(),
          if (widget.spray && _data != null) ...[
            Card(
              child: ListTile(
                title: const Text('Trạng thái mưa'),
                subtitle: Text(
                  [
                    rain == 0 || rain == 1
                        ? '$rainStatus (DO $rain)'
                        : rainStatus,
                    if (_data?['spray_demo_available'] == false)
                      'Máy chủ chưa mở phun nước thử.',
                  ].join('\n'),
                ),
              ),
            ),
            Card(
              child: ListTile(
                title: const Text('Bình nước'),
                subtitle: Text(_waterSummary(water)),
              ),
            ),
          ],
          if (_data != null)
            Card(
              child: ListTile(
                leading: const Icon(Icons.sensors),
                title: Text(
                  _data?['online'] == true
                      ? 'Bộ điều khiển đang kết nối'
                      : 'Bộ điều khiển ngoại tuyến',
                ),
              ),
            ),
          if (widget.isAdmin) ...[
            const SizedBox(height: 12),
            TextField(
              controller: _seconds,
              keyboardType: TextInputType.number,
              decoration: const InputDecoration(
                labelText: 'Thời lượng (1–30 giây)',
                border: OutlineInputBorder(),
              ),
            ),
            const SizedBox(height: 8),
            Wrap(
              spacing: 8,
              children: [
                FilledButton(
                  onPressed: !_sending && canStart
                      ? () => _change('start')
                      : null,
                  child: Text(widget.spray ? 'Phun thử' : 'Bắt đầu tưới'),
                ),
                OutlinedButton(
                  onPressed: !_sending && isActive
                      ? () => _change('stop')
                      : null,
                  child: const Text('Dừng'),
                ),
              ],
            ),
          ] else
            const ListTile(
              title: Text('Chỉ quản trị viên được điều khiển bơm.'),
            ),
          const SizedBox(height: 16),
          Text('Lịch sử', style: Theme.of(context).textTheme.titleMedium),
          if (_data != null && history.isEmpty)
            const ListTile(title: Text('Chưa có lượt chạy.')),
          for (final run in history)
            ListTile(
              title: Text(
                '${_runLabel(run, run['state'])} · ${run['seconds']} giây yêu cầu',
              ),
              subtitle: Text(
                [
                  '${timeLabel(run['requested_at'])} · ${run['requested_by'] ?? '—'}',
                  _runDetail(run, run['state'], waterTracked: waterTracked),
                ].where((line) => line.isNotEmpty).join('\n'),
              ),
            ),
        ],
      ),
    );
  }
}

DateTime? _vietnamDate(Object? epochMillis) => epochMillis is num
    ? DateTime.fromMillisecondsSinceEpoch(
        epochMillis.toInt(),
        isUtc: true,
      ).add(const Duration(hours: 7))
    : null;

DateTime _vietnamNow() => DateTime.now().toUtc().add(const Duration(hours: 7));

String _twoDigits(int value) => value.toString().padLeft(2, '0');

String _formatScheduleDate(DateTime time) =>
    '${_twoDigits(time.hour)}:${_twoDigits(time.minute)} · '
    '${_twoDigits(time.day)}/${_twoDigits(time.month)}/${time.year}';

class _SprayScheduleForm extends StatefulWidget {
  const _SprayScheduleForm();

  @override
  State<_SprayScheduleForm> createState() => _SprayScheduleFormState();
}

class _SprayScheduleFormState extends State<_SprayScheduleForm> {
  DateTime _when = _vietnamNow().add(const Duration(minutes: 5));
  int? _duration = 5;
  bool _confirmed = false;
  String? _error;

  Future<void> _pickDate() async {
    final today = _vietnamNow();
    final date = await showDatePicker(
      context: context,
      initialDate: _when.isBefore(today) ? today : _when,
      firstDate: today,
      lastDate: DateTime(today.year + 1, today.month, today.day),
    );
    if (!mounted || date == null) return;
    setState(() {
      _when = DateTime.utc(
        date.year,
        date.month,
        date.day,
        _when.hour,
        _when.minute,
      );
      _error = null;
    });
  }

  Future<void> _pickTime() async {
    final time = await showTimePicker(
      context: context,
      initialTime: TimeOfDay.fromDateTime(_when),
      builder: (context, child) => MediaQuery(
        data: MediaQuery.of(context).copyWith(alwaysUse24HourFormat: true),
        child: child!,
      ),
    );
    if (!mounted || time == null) return;
    setState(() {
      _when = DateTime.utc(
        _when.year,
        _when.month,
        _when.day,
        time.hour,
        time.minute,
      );
      _error = null;
    });
  }

  void _submit() {
    final duration = _duration;
    final start = DateTime.utc(
      _when.year,
      _when.month,
      _when.day,
      _when.hour,
      _when.minute,
    );
    if (duration == null || duration < 1 || duration > 30) {
      setState(() => _error = 'Nhập thời lượng từ 1 đến 30 giây.');
      return;
    }
    if (!start.isAfter(_vietnamNow())) {
      setState(() => _error = 'Chọn thời điểm sắp tới.');
      return;
    }
    Navigator.pop(context, {
      'run_at_local': start.toIso8601String().substring(0, 16),
      'seconds': duration,
      'confirmed': true,
    });
  }

  @override
  Widget build(BuildContext context) => AlertDialog(
    title: const Text('Đặt lịch phun'),
    scrollable: true,
    content: Column(
      crossAxisAlignment: CrossAxisAlignment.start,
      mainAxisSize: MainAxisSize.min,
      children: [
        Text('${_formatScheduleDate(_when)} · Giờ Việt Nam'),
        Wrap(
          spacing: 8,
          children: [
            TextButton(onPressed: _pickDate, child: const Text('Chọn ngày')),
            TextButton(onPressed: _pickTime, child: const Text('Chọn giờ')),
          ],
        ),
        TextFormField(
          initialValue: '5',
          onChanged: (value) =>
              setState(() => _duration = int.tryParse(value.trim())),
          keyboardType: TextInputType.number,
          decoration: const InputDecoration(labelText: 'Số giây phun (1–30)'),
        ),
        const SizedBox(height: 12),
        const Text(
          'Bơm có thể bắt đầu trong vòng 1 phút sau giờ hẹn. '
          'Giữ khu vực phun an toàn trong suốt thời gian này.',
        ),
        CheckboxListTile(
          contentPadding: EdgeInsets.zero,
          controlAffinity: ListTileControlAffinity.leading,
          title: const Text(
            'Đã kiểm tra khu vực an toàn và bình chứa nước sạch.',
          ),
          value: _confirmed,
          onChanged: (value) => setState(() => _confirmed = value == true),
        ),
        if (_error case final error?)
          Text(
            error,
            style: TextStyle(color: Theme.of(context).colorScheme.error),
          ),
      ],
    ),
    actions: [
      TextButton(
        onPressed: () => Navigator.pop(context),
        child: const Text('Hủy'),
      ),
      FilledButton(
        onPressed: _confirmed ? _submit : null,
        child: const Text('Lưu lịch phun'),
      ),
    ],
  );
}
