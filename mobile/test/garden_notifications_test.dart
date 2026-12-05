import 'package:firebase_messaging/firebase_messaging.dart';
import 'package:flutter/foundation.dart';
import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:flutter_local_notifications/flutter_local_notifications.dart';
import 'package:ptit_garden/garden_notifications.dart';

void main() {
  TestWidgetsFlutterBinding.ensureInitialized();
  const channel = MethodChannel('dexterous.com/flutter/local_notifications');

  test(
    'posts foreground test and alert messages to Android notifications',
    () async {
      debugDefaultTargetPlatformOverride = TargetPlatform.android;
      AndroidFlutterLocalNotificationsPlugin.registerWith();
      final messenger =
          TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger;
      final calls = <MethodCall>[];
      messenger.setMockMethodCallHandler(channel, (call) async {
        calls.add(call);
        return null;
      });
      addTearDown(() {
        messenger.setMockMethodCallHandler(channel, null);
        debugDefaultTargetPlatformOverride = null;
      });

      await createGardenChannel();
      await showGardenNotification(const RemoteMessage(data: {'type': 'test'}));
      await showGardenNotification(
        const RemoteMessage(
          data: {'type': 'alert', 'alertId': 'test-alert-id'},
        ),
      );
      await showGardenNotification(
        const RemoteMessage(
          data: {'type': 'alert', 'alertId': '/not-an-alert-id'},
        ),
      );

      expect(calls.map((call) => call.method), [
        'createNotificationChannel',
        'show',
        'show',
      ]);
      expect(calls[1].arguments['body'], 'Bạn đã nhận được thông báo thử.');
      expect(calls[2].arguments['payload'], 'test-alert-id');
      expect(
        calls[2].arguments['platformSpecifics']['channelId'],
        'garden_alerts',
      );
    },
  );
}
