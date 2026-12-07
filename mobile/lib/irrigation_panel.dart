import 'dart:async';

import 'package:material_ui/material_ui.dart';

import 'garden_api.dart';

const _fields = <String, String>{
  'dry_raw': 'Mốc đất khô (ADC)',
  'wet_raw': 'Mốc đất ướt (ADC)',
  'soil_start': 'Bật tưới khi đất ≤ (%)',
  'soil_stop': 'Dừng tưới khi đất ≥ (%)',
  'humidity_min': 'Độ ẩm không khí tối thiểu (% RH)',
  'humidity_max': 'Độ ẩm không khí tối đa (% RH)',
  'temperature_min': 'Nhiệt độ tối thiểu (°C)',
  'temperature_max': 'Nhiệt độ tối đa (°C)',
  'seconds': 'Thời lượng tối đa (giây)',
};

class IrrigationPanel extends StatefulWidget {
  const IrrigationPanel({super.key, required this.api, required this.isAdmin});
  final GardenApi api;
  final bool isAdmin;

  @override
  State<IrrigationPanel> createState() => _IrrigationPanelState();
}

class _IrrigationPanelState extends State<IrrigationPanel> {
  static const _path = '/api/irrigation';
  Json? _data;
  String? _error;
  Timer? _timer;
  Completer<void>? _pending;

  @override
  void initState() {
    super.initState();
    unawaited(_request());
    _timer = Timer.periodic(const Duration(seconds: 5), (_) => _request());
  }

  @override
  void dispose() {
    _timer?.cancel();
    super.dispose();
  }

  Future<void> _request([String? route, Json? changes]) async {
    while (_pending != null) {
      if (route == null) return;
      await _pending!.future;
      if (!mounted) return;
    }
    final pending = _pending = Completer<void>();
    try {
      final data = await (route == null
          ? widget.api.get(_path)
          : widget.api.json('PUT', route, body: changes));
      if (mounted) {
        setState(() {
          _data = data;
          _error = null;
        });
      }
    } catch (error) {
      if (mounted) {
        final message = error is GardenException
            ? error.message
            : 'Chưa cập nhật được dữ liệu tưới.';
        setState(() => _error = message);
      }
    } finally {
      _pending = null;
      pending.complete();
    }
  }

  Future<void> _edit(Json saved) async {
    final changes = await showDialog<Json>(
      context: context,
      builder: (_) => _IrrigationSettings(data: saved),
    );
    if (changes != null && mounted) await _request(_path, changes);
  }

  Widget _metric(String label, Object? value, String unit) => Column(
    crossAxisAlignment: CrossAxisAlignment.start,
    children: [
      Text(label, style: Theme.of(context).textTheme.labelMedium),
      const SizedBox(height: 5),
      Text(
        value is num ? '${value.toStringAsFixed(1)} $unit' : '—',
        style: Theme.of(context).textTheme.titleMedium,
      ),
    ],
  );

  @override
  Widget build(BuildContext context) {
    final data = _data;
    if (data == null) {
      return _error == null ? const LinearProgressIndicator() : Text(_error!);
    }
    final metrics = object(data['metrics']);
    final crops = rows(data['crops']);
    final cropId = data['crop_id'];
    final crop = crops.where((entry) => entry['id'] == cropId).firstOrNull;
    final names = (crop?['pests'] as List?)?.join(', ');
    return Card(
      child: Padding(
        padding: const EdgeInsets.all(16),
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            Text(
              'Điều kiện trong vườn',
              style: Theme.of(context).textTheme.titleLarge,
            ),
            const SizedBox(height: 12),
            Wrap(
              spacing: 18,
              runSpacing: 10,
              children: [
                _metric(
                  'Độ ẩm đất tương đối',
                  _error == null ? metrics['soil_percent'] : null,
                  '%',
                ),
                _metric(
                  'Độ ẩm không khí',
                  _error == null
                      ? object(metrics['air_humidity_pct'])['value']
                      : null,
                  '% RH',
                ),
                _metric(
                  'Nhiệt độ',
                  _error == null
                      ? object(metrics['temperature_c'])['value']
                      : null,
                  '°C',
                ),
              ],
            ),
            if (metrics['soil_raw'] case final Map reading)
              Text('Đất: ${reading['value']} ADC'),
            const Divider(height: 28),
            if (widget.isAdmin)
              DropdownButton<String>(
                isExpanded: true,
                value: crop?['id'] as String?,
                hint: const Text('Chọn cây đang theo dõi'),
                items: crops
                    .map(
                      (item) => DropdownMenuItem(
                        value: item['id'] as String,
                        child: Text(item['name'].toString()),
                      ),
                    )
                    .toList(),
                onChanged: (value) {
                  if (value != null && value != cropId) {
                    unawaited(
                      _request('$_path/crop', {
                        'crop_id': value,
                        'revision': data['profile_revision'],
                      }),
                    );
                  }
                },
              )
            else if (crop != null)
              Text('Cây ăn quả đang theo dõi: ${crop['name']}'),
            if (names != null) Text('Côn trùng theo dõi: $names'),
            const SizedBox(height: 8),
            Text(
              data['enabled'] == true
                  ? 'Tưới tự động đang bật'
                  : 'Tưới thủ công',
            ),
            Text(
              _error ??
                  switch (data['status']) {
                    'choose_crop' => 'Chọn hồ sơ cây để cài đặt tưới.',
                    'calibration' => 'Cần hiệu chuẩn hai mốc ADC.',
                    'missing' => 'Chờ đủ ba số đo mới.',
                    'outside' =>
                      'Nhiệt độ hoặc độ ẩm không khí ngoài khoảng cho phép.',
                    'wet' => 'Đất đã đạt ngưỡng dừng tưới.',
                    'dry' => 'Đất dưới ngưỡng bật tưới.',
                    'hold' => 'Độ ẩm đất nằm giữa hai ngưỡng.',
                    _ => 'Có thể điều khiển bơm bằng tay.',
                  },
            ),
            if (widget.isAdmin && data['settings'] != null)
              TextButton.icon(
                icon: const Icon(Icons.tune),
                label: const Text('Cài đặt ngưỡng'),
                onPressed: () => _edit(data),
              ),
          ],
        ),
      ),
    );
  }
}

class _IrrigationSettings extends StatefulWidget {
  const _IrrigationSettings({required this.data});
  final Json data;

  @override
  State<_IrrigationSettings> createState() => _IrrigationSettingsState();
}

class _IrrigationSettingsState extends State<_IrrigationSettings> {
  final _form = GlobalKey<FormState>();
  late bool _enabled = widget.data['enabled'] == true;
  late final _inputs = _fields.map((key, _) {
    final saved =
        object(widget.data['settings'])[key] ??
        object(widget.data['calibration'])[key];
    return MapEntry(key, TextEditingController(text: saved?.toString() ?? ''));
  });

  @override
  void dispose() {
    for (final controller in _inputs.values) {
      controller.dispose();
    }
    super.dispose();
  }

  void _save() {
    if (!_form.currentState!.validate()) return;
    final values = _inputs.map(
      (key, input) =>
          MapEntry(key, num.tryParse(input.text.trim().replaceAll(',', '.'))),
    );
    Navigator.pop(context, <String, dynamic>{
      for (final key in [
        'crop_id',
        'profile_revision',
        'soil_revision',
        'revision',
      ])
        key: widget.data[key],
      'enabled': _enabled,
      'calibration': {
        'dry_raw': values.remove('dry_raw'),
        'wet_raw': values.remove('wet_raw'),
      },
      'settings': values,
    });
  }

  @override
  Widget build(BuildContext context) => AlertDialog(
    title: const Text('Ngưỡng tưới theo cây'),
    scrollable: true,
    content: Form(
      key: _form,
      child: Column(
        mainAxisSize: MainAxisSize.min,
        children: [
          SwitchListTile(
            contentPadding: EdgeInsets.zero,
            title: const Text('Tưới tự động'),
            value: _enabled,
            onChanged: (value) => setState(() => _enabled = value),
          ),
          const Text(
            'Chỉnh ngưỡng theo điều kiện tại vườn. Bơm nghỉ tối thiểu 5 phút giữa hai lượt.',
          ),
          for (final field in _fields.entries)
            Padding(
              padding: const EdgeInsets.only(top: 10),
              child: TextFormField(
                controller: _inputs[field.key],
                keyboardType: const TextInputType.numberWithOptions(
                  decimal: true,
                ),
                decoration: InputDecoration(labelText: field.value),
                validator: (raw) {
                  final value = raw?.trim().replaceAll(',', '.') ?? '';
                  if (!_enabled &&
                      field.key.endsWith('_raw') &&
                      value.isEmpty) {
                    return null;
                  }
                  return num.tryParse(value)?.isFinite == true
                      ? null
                      : 'Nhập số hợp lệ';
                },
              ),
            ),
        ],
      ),
    ),
    actions: [
      TextButton(
        onPressed: () => Navigator.pop(context),
        child: const Text('Hủy'),
      ),
      FilledButton(onPressed: _save, child: const Text('Lưu ngưỡng')),
    ],
  );
}
