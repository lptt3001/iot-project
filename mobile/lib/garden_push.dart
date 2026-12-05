import 'dart:async';
import 'dart:math';

import 'package:firebase_core/firebase_core.dart';
import 'package:firebase_messaging/firebase_messaging.dart';
import 'package:flutter/foundation.dart';

import 'garden_api.dart';
import 'garden_notifications.dart';

class GardenPush {
  GardenPush(this.api);
  final GardenApi api;
  FirebaseMessaging? _messaging;
  String? _installationId;
  bool _active = false;
  bool _actionNotifications = false;
  Completer<String>? _registration;
  Future<void> _operations = Future.value();
  final _streams = <StreamSubscription<dynamic>>[];

  bool get available => _messaging != null;

  Future<void> initialize({
    required ValueChanged<RemoteMessage> foreground,
    required ValueChanged<RemoteMessage> opened,
    required void Function(String id, String? decision) notificationOpened,
    required VoidCallback changed,
  }) async {
    if (kIsWeb || defaultTargetPlatform != TargetPlatform.android) return;
    try {
      await Firebase.initializeApp();
    } on FirebaseException {
      return;
    }
    final messaging = _messaging = FirebaseMessaging.instance;
    try {
      await gardenNotifications.initialize(
        settings: gardenNotificationSettings,
        onDidReceiveNotificationResponse: (response) {
          final id = response.payload;
          if (id != null) notificationOpened(id, response.actionId);
        },
      );
      await createGardenChannel();
      FirebaseMessaging.onBackgroundMessage(sprayBackgroundMessage);
      _actionNotifications = true;
      final launch = await gardenNotifications
          .getNotificationAppLaunchDetails();
      final response = launch?.notificationResponse;
      final id = response?.payload;
      if (launch?.didNotificationLaunchApp == true && id != null) {
        notificationOpened(id, response?.actionId);
      }
    } catch (_) {
      _actionNotifications = false;
    }
    _streams.addAll([
      FirebaseMessaging.onMessage.listen((message) {
        if (_active && _actionNotifications) {
          final show = actionableAlert(message) != null
              ? showSprayNotification
              : showGardenNotification;
          unawaited(show(message).catchError((Object _) {}));
        }
        foreground(message);
      }),
      FirebaseMessaging.onMessageOpenedApp.listen(opened),
      messaging.onRegistered.listen((fid) {
        final registration = _registration;
        if (registration != null) {
          if (!registration.isCompleted) registration.complete(fid);
          return;
        }
        if (!_active) return;
        unawaited(
          _serialize(() async {
            if (_active &&
                _allowed(await messaging.getNotificationSettings())) {
              await _register(fid);
              changed();
            }
          }).catchError((Object _) {}),
        );
      }),
    ]);
    final initial = await messaging.getInitialMessage();
    if (initial != null) opened(initial);
  }

  bool _allowed(NotificationSettings settings) =>
      settings.authorizationStatus == AuthorizationStatus.authorized ||
      settings.authorizationStatus == AuthorizationStatus.provisional;

  void activate() => _active = true;

  void pause() => _active = false;

  Future<T> _serialize<T>(Future<T> Function() run) {
    final result = _operations.then((_) => run());
    _operations = result.then<void>((_) {}, onError: (Object _) {});
    return result;
  }

  Future<String> _installation() async {
    if (_installationId case final id?) return id;
    const key = 'fcm_installation';
    final saved = await api.storage.read(key: key);
    if (saved != null) return _installationId = saved;
    final random = Random.secure();
    final id = List.generate(
      16,
      (_) => random.nextInt(256).toRadixString(16).padLeft(2, '0'),
    ).join();
    await api.storage.write(key: key, value: id);
    return _installationId = id;
  }

  Future<void> _register(String fid) async {
    final id = await _installation();
    if (!_active) return;
    await api.json(
      'PUT',
      '/api/mobile-push',
      body: {
        'installation_id': id,
        'fid': fid,
        'action_notifications': _actionNotifications,
      },
    );
  }

  Future<bool> sync({bool prompt = false}) => _serialize(() async {
    final messaging = _messaging;
    if (!_active || messaging == null) return false;
    final configuration = await api.get('/api/mobile-push');
    if (configuration['configured'] != true) {
      throw const GardenException(503, 'Máy chủ chưa cấu hình Firebase.');
    }
    final settings = prompt
        ? await messaging.requestPermission()
        : await messaging.getNotificationSettings();
    if (!_active) return false;
    if (!_allowed(settings)) {
      final saved =
          _installationId ?? await api.storage.read(key: 'fcm_installation');
      if (saved != null && _active) {
        await api.json(
          'DELETE',
          '/api/mobile-push',
          body: {'installation_id': saved},
        );
      }
      return false;
    }
    final registration = _registration = Completer<String>();
    try {
      final results = await Future.wait<Object?>([
        registration.future,
        messaging.register().then<Object?>((_) => null),
      ], eagerError: true).timeout(const Duration(seconds: 12));
      await _register(results.first as String);
    } on TimeoutException {
      throw const GardenException(503, 'Chưa lấy được mã nhận FCM.');
    } finally {
      _registration = null;
    }
    return _active;
  });

  Future<String> sendTest() => _serialize(() async {
    if (!_active) throw const GardenException(401, 'Hãy đăng nhập lại.');
    final response = await api.json(
      'POST',
      '/api/mobile-push/test',
      body: {'installation_id': await _installation()},
    );
    return response['status']?.toString() ?? 'failed';
  });

  Future<void> unlink() {
    pause();
    return _serialize(() async {
      final messaging = _messaging;
      if (messaging == null) return;
      final id =
          _installationId ?? await api.storage.read(key: 'fcm_installation');
      if (id == null) return;
      try {
        await api.json(
          'DELETE',
          '/api/mobile-push',
          body: {'installation_id': id},
        );
      } catch (_) {
        // Unregistering this installation also invalidates delivery if Workers is unavailable.
        await messaging.unregister().timeout(const Duration(seconds: 8));
        rethrow;
      }
    });
  }

  void dispose() {
    pause();
    for (final stream in _streams) {
      unawaited(stream.cancel());
    }
  }
}
