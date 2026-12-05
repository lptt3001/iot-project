import 'dart:async';

import 'package:firebase_messaging/firebase_messaging.dart';
import 'package:flutter_secure_storage/flutter_secure_storage.dart';
import 'package:http/http.dart' as http;
import 'package:material_ui/material_ui.dart';

import 'garden_api.dart';
import 'garden_push.dart';
import 'garden_screens.dart';

void main() {
  WidgetsFlutterBinding.ensureInitialized();
  const origin = String.fromEnvironment(
    'GARDEN_API_ORIGIN',
    defaultValue: 'https://ptit-garden.hieunao96.workers.dev',
  );
  runApp(
    GardenApp(
      api: GardenApi(
        client: http.Client(),
        storage: const FlutterSecureStorage(),
        base: Uri.parse(origin),
      ),
    ),
  );
}

class GardenApp extends StatefulWidget {
  const GardenApp({super.key, required this.api});
  final GardenApi api;

  @override
  State<GardenApp> createState() => _GardenAppState();
}

class _GardenAppState extends State<GardenApp> with WidgetsBindingObserver {
  final _navigator = GlobalKey<NavigatorState>();
  final _messages = GlobalKey<ScaffoldMessengerState>();
  late final GardenPush _push;
  Json? _dashboard;
  String? _startupError;
  String? _pendingAlert;
  String? _pendingDecision;
  String? _openAlertId;
  String? _pushError;
  var _restoring = true;
  var _signingOut = false;
  var _pushReady = false;
  var _pushBusy = false;
  var _tab = 0;

  GardenApi get _api => widget.api;

  @override
  void initState() {
    super.initState();
    WidgetsBinding.instance.addObserver(this);
    _api.onSessionExpired = _expire;
    _push = GardenPush(_api);
    unawaited(_initializePush());
    unawaited(_restore());
  }

  Future<void> _initializePush() async {
    try {
      await _push.initialize(
        foreground: _foregroundMessage,
        opened: _messageOpened,
        notificationOpened: (id, decision) {
          if (!mounted ||
              _signingOut ||
              !RegExp(r'^[a-zA-Z0-9-]{1,100}$').hasMatch(id)) {
            return;
          }
          _pendingAlert = id;
          _pendingDecision = const {'approve', 'reject'}.contains(decision)
              ? decision
              : null;
          _openPendingAlert();
        },
        changed: () {
          if (mounted && _dashboard != null) setState(() => _pushReady = true);
        },
      );
    } catch (_) {
      if (mounted) setState(() => _pushError = 'Không khởi tạo được Firebase.');
    }
    if (!mounted) return;
    setState(() {});
    if (_dashboard != null) unawaited(_syncPush());
  }

  Future<void> _restore() async {
    setState(() {
      _restoring = true;
      _startupError = null;
    });
    try {
      final dashboard = await _api.restore();
      if (mounted && dashboard != null) _signedIn(dashboard);
    } catch (error) {
      if (mounted) setState(() => _startupError = errorText(error));
    } finally {
      if (mounted) setState(() => _restoring = false);
    }
  }

  void _expire() {
    _push.pause();
    if (!mounted) return;
    _navigator.currentState?.popUntil((route) => route.isFirst);
    setState(() {
      _dashboard = null;
      _tab = 0;
      _pushReady = false;
      _pushError = null;
    });
  }

  void _signedIn(Json dashboard) {
    setState(() => _dashboard = dashboard);
    _push.activate();
    unawaited(_syncPush());
    WidgetsBinding.instance.addPostFrameCallback((_) => _openPendingAlert());
  }

  Future<void> _logout() async {
    if (_signingOut) return;
    setState(() => _signingOut = true);
    String? message;
    try {
      await _push.unlink();
    } catch (_) {
      message = 'Không xác nhận được việc hủy đăng ký thông báo.';
    }
    try {
      await _api.logout();
    } catch (_) {
      message ??=
          'Phiên đã xóa trên máy. Chưa xác nhận được đăng xuất trên máy chủ.';
    }
    if (!mounted) return;
    _pendingAlert = null;
    _pendingDecision = null;
    _expire();
    setState(() => _signingOut = false);
    if (message != null) _snack(message);
  }

  @override
  void didChangeAppLifecycleState(AppLifecycleState state) {
    if (state == AppLifecycleState.resumed &&
        _dashboard != null &&
        !_signingOut) {
      unawaited(_syncPush());
    }
  }

  Future<void> _syncPush({bool prompt = false}) async {
    if (!_push.available || _pushBusy || _dashboard == null || _signingOut) {
      return;
    }
    setState(() => _pushBusy = true);
    try {
      final enabled = await _push.sync(prompt: prompt);
      if (!mounted || _dashboard == null || _signingOut) return;
      setState(() {
        _pushReady = enabled;
        _pushError = prompt && !enabled
            ? 'Hãy cấp quyền thông báo trong cài đặt Android.'
            : null;
      });
    } catch (error) {
      if (!mounted || _dashboard == null || _signingOut) return;
      setState(() {
        _pushReady = false;
        _pushError = errorText(error);
      });
    } finally {
      if (mounted) setState(() => _pushBusy = false);
    }
  }

  Future<void> _testPush() async {
    if (_pushBusy || _signingOut || !_pushReady) return;
    setState(() => _pushBusy = true);
    try {
      final status = await _push.sendTest();
      if (mounted && _dashboard != null) {
        if (status == 'removed') setState(() => _pushReady = false);
        _snack(switch (status) {
          'accepted' => 'Firebase đã tiếp nhận thông báo thử.',
          'removed' => 'Mã nhận đã hết hiệu lực. Hãy bật lại thông báo.',
          _ => 'Gửi thử chưa thành công. Hãy thử lại sau.',
        });
      }
    } catch (error) {
      if (mounted && _dashboard != null) _snack(errorText(error));
    } finally {
      if (mounted) setState(() => _pushBusy = false);
    }
  }

  void _snack(String text, {SnackBarAction? action}) {
    _messages.currentState?.showSnackBar(
      SnackBar(content: Text(text), action: action),
    );
  }

  String? _alertId(RemoteMessage message) {
    final id = message.data['alertId'];
    return message.data['type'] == 'alert' &&
            id is String &&
            RegExp(r'^[a-zA-Z0-9-]{1,100}$').hasMatch(id)
        ? id
        : null;
  }

  void _foregroundMessage(RemoteMessage message) {
    if (_dashboard == null || _signingOut) return;
    final id = _alertId(message);
    if (id != null) {
      _snack(
        'Có cảnh báo mới trong vườn.',
        action: SnackBarAction(label: 'Xem', onPressed: () => _showAlert(id)),
      );
    } else if (message.data['type'] == 'test') {
      _snack('Bạn đã nhận được thông báo thử.');
    }
  }

  void _messageOpened(RemoteMessage message) {
    if (!mounted || _signingOut) return;
    if (_alertId(message) case final id?) {
      _pendingAlert = id;
      _pendingDecision = null;
    }
    _openPendingAlert();
  }

  void _openPendingAlert() {
    final id = _pendingAlert;
    if (id == null || _dashboard == null || _navigator.currentState == null) {
      return;
    }
    final decision = _pendingDecision;
    _pendingAlert = null;
    _pendingDecision = null;
    _showAlert(id, decision: decision);
  }

  void _showAlert(String id, {String? decision}) {
    final navigator = _navigator.currentState;
    if (_dashboard == null ||
        _signingOut ||
        navigator == null ||
        (_openAlertId == id && decision == null)) {
      return;
    }
    navigator.popUntil((route) => route.isFirst);
    setState(() => _tab = 1);
    _openAlertId = id;
    unawaited(
      navigator
          .push<void>(
            MaterialPageRoute(
              builder: (_) =>
                  AlertDetail(api: _api, id: id, initialDecision: decision),
            ),
          )
          .whenComplete(() {
            if (_openAlertId == id) _openAlertId = null;
          }),
    );
  }

  @override
  void dispose() {
    WidgetsBinding.instance.removeObserver(this);
    _api.onSessionExpired = null;
    _api.client.close();
    _push.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    return MaterialApp(
      title: 'PTIT Garden',
      navigatorKey: _navigator,
      scaffoldMessengerKey: _messages,
      theme: ThemeData(
        colorScheme: ColorScheme.fromSeed(seedColor: const Color(0xFF21654D)),
        scaffoldBackgroundColor: const Color(0xFFF6F8F3),
      ),
      home: _home(),
    );
  }

  Widget _home() {
    if (_restoring || _signingOut) {
      return const Scaffold(body: Center(child: CircularProgressIndicator()));
    }
    final startupError = _startupError;
    if (startupError != null) {
      return Scaffold(
        body: Center(
          child: ErrorPanel(message: startupError, retry: _restore),
        ),
      );
    }
    final dashboard = _dashboard;
    if (dashboard == null) {
      return LoginScreen(
        signIn: (username, password) async {
          final result = await _api.login(username, password);
          if (mounted) _signedIn(result);
        },
      );
    }
    final account = object(dashboard['account']);
    final titles = ['Tổng quan', 'Cảnh báo', 'Tưới tiêu', 'Phòng trừ sâu hại'];
    return Scaffold(
      appBar: AppBar(
        title: Text(titles[_tab]),
        actions: [
          IconButton(
            tooltip: 'Đăng xuất',
            onPressed: _logout,
            icon: const Icon(Icons.logout),
          ),
        ],
      ),
      body: switch (_tab) {
        0 => Overview(
          api: _api,
          initial: dashboard,
          showAlert: _showAlert,
          pushPanel: Card(
            child: Padding(
              padding: const EdgeInsets.all(16),
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  const Text(
                    'Thông báo',
                    style: TextStyle(fontWeight: FontWeight.bold),
                  ),
                  const SizedBox(height: 6),
                  Text(
                    _pushError ??
                        (_pushReady
                            ? 'Thiết bị đã đăng ký nhận thông báo.'
                            : _push.available
                            ? 'Bật thông báo để nhận cảnh báo mới.'
                            : 'Bản cài chưa có cấu hình Firebase.'),
                  ),
                  if (_push.available) ...[
                    const SizedBox(height: 10),
                    Wrap(
                      spacing: 8,
                      children: [
                        OutlinedButton(
                          onPressed: _pushBusy || _pushReady
                              ? null
                              : () => _syncPush(prompt: true),
                          child: const Text('Bật thông báo'),
                        ),
                        FilledButton(
                          onPressed: _pushBusy || !_pushReady
                              ? null
                              : _testPush,
                          child: const Text('Gửi thử'),
                        ),
                      ],
                    ),
                  ],
                ],
              ),
            ),
          ),
        ),
        1 => AlertList(api: _api, showAlert: _showAlert),
        _ => PumpScreen(
          key: ValueKey(_tab),
          api: _api,
          spray: _tab == 3,
          isAdmin: account['role'] == 'admin',
        ),
      },
      bottomNavigationBar: NavigationBar(
        selectedIndex: _tab,
        onDestinationSelected: (value) => setState(() => _tab = value),
        destinations: const [
          NavigationDestination(
            icon: Icon(Icons.dashboard_outlined),
            label: 'Tổng quan',
          ),
          NavigationDestination(
            icon: Icon(Icons.warning_amber),
            label: 'Cảnh báo',
          ),
          NavigationDestination(
            icon: Icon(Icons.water_drop_outlined),
            label: 'Tưới tiêu',
          ),
          NavigationDestination(
            icon: Icon(Icons.grass),
            label: 'Phòng trừ sâu',
          ),
        ],
      ),
    );
  }
}
