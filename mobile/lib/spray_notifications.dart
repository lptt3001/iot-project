import 'package:firebase_messaging/firebase_messaging.dart';
import 'package:flutter_local_notifications/flutter_local_notifications.dart';

final sprayNotifications = FlutterLocalNotificationsPlugin();
const sprayNotificationSettings = InitializationSettings(
  android: AndroidInitializationSettings('@mipmap/ic_launcher'),
);

String? actionableAlert(RemoteMessage message) {
  final id = message.data['alertId'];
  return message.data['sprayActions'] == '1' &&
          id is String &&
          RegExp(r'^[a-zA-Z0-9-]{1,100}$').hasMatch(id)
      ? id
      : null;
}

Future<void> showSprayNotification(RemoteMessage message) async {
  final id = actionableAlert(message);
  if (id == null) return;
  var notificationId = 0;
  for (final code in id.codeUnits) {
    notificationId = (notificationId * 31 + code) & 0x7fffffff;
  }
  await sprayNotifications.show(
    id: notificationId,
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
  await sprayNotifications.initialize(settings: sprayNotificationSettings);
  await showSprayNotification(message);
}
