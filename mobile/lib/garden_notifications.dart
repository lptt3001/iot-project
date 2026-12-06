import 'package:firebase_messaging/firebase_messaging.dart';
import 'package:flutter_local_notifications/flutter_local_notifications.dart';

final gardenNotifications = FlutterLocalNotificationsPlugin();
const gardenNotificationSettings = InitializationSettings(
  android: AndroidInitializationSettings('@mipmap/ic_launcher'),
);

const gardenChannel = AndroidNotificationChannel(
  'garden_alerts',
  'Cảnh báo PTIT Garden',
  importance: Importance.high,
);

Future<void> createGardenChannel() async {
  await gardenNotifications
      .resolvePlatformSpecificImplementation<
        AndroidFlutterLocalNotificationsPlugin
      >()
      ?.createNotificationChannel(gardenChannel);
}

String? notificationAlertId(RemoteMessage message) {
  final id = message.data['alertId'];
  return const {'alert', 'pump'}.contains(message.data['type']) &&
          id is String &&
          RegExp(r'^[a-zA-Z0-9-]{1,100}$').hasMatch(id)
      ? id
      : null;
}

String? actionableAlert(RemoteMessage message) =>
    message.data['type'] == 'alert' && message.data['sprayActions'] == '1'
    ? notificationAlertId(message)
    : null;

String? pumpNotificationText(RemoteMessage message) {
  final body = message.data['body'];
  return message.data['type'] == 'pump' && body is String && body.length <= 250
      ? body
      : null;
}

int _notificationId(String key) {
  var id = 0;
  for (final code in key.codeUnits) {
    id = (id * 31 + code) & 0x7fffffff;
  }
  return id;
}

Future<void> showGardenNotification(RemoteMessage message) async {
  final id = notificationAlertId(message);
  final isTest = message.data['type'] == 'test';
  final pumpText = pumpNotificationText(message);
  if (id == null && !isTest && pumpText == null) return;
  await gardenNotifications.show(
    id: _notificationId(
      pumpText != null ? 'pump:${message.data['eventId']}' : id ?? 'test',
    ),
    title: 'PTIT Garden',
    body:
        pumpText ??
        (isTest
            ? 'Bạn đã nhận được thông báo thử.'
            : 'Có cảnh báo mới trong vườn.'),
    payload: id,
    notificationDetails: NotificationDetails(
      android: AndroidNotificationDetails(
        gardenChannel.id,
        gardenChannel.name,
        importance: Importance.high,
        priority: Priority.high,
      ),
    ),
  );
}

Future<void> showSprayNotification(RemoteMessage message) async {
  final id = actionableAlert(message);
  if (id == null) return;
  await gardenNotifications.show(
    id: _notificationId(id),
    title: 'PTIT Garden · Cảnh báo sâu hại',
    body: 'Mở ảnh và chọn cách xử lý.',
    payload: id,
    notificationDetails: const NotificationDetails(
      android: AndroidNotificationDetails(
        'pest_alerts',
        'Cảnh báo sâu hại',
        importance: Importance.high,
        priority: Priority.high,
        actions: [
          AndroidNotificationAction(
            'approve',
            'Chấp nhận phun',
            showsUserInterface: true,
          ),
          AndroidNotificationAction(
            'reject',
            'Từ chối',
            showsUserInterface: true,
          ),
        ],
      ),
    ),
  );
}

@pragma('vm:entry-point')
Future<void> sprayBackgroundMessage(RemoteMessage message) async {
  if (actionableAlert(message) == null) return;
  await gardenNotifications.initialize(settings: gardenNotificationSettings);
  await showSprayNotification(message);
}
