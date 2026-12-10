import 'dart:convert';

import 'package:flutter/services.dart';
import 'package:flutter_secure_storage/flutter_secure_storage.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' as http;
import 'package:http/testing.dart';
import 'package:material_ui/material_ui.dart';
import 'package:ptit_garden/garden_api.dart';
import 'package:ptit_garden/garden_screens.dart';

void main() {
  testWidgets('A viewer sees the shared Vietnam time and schedule updates', (
    tester,
  ) async {
    var status = 'pending';
    String? reason;
    var scheduleReads = 0;
    final runAt = DateTime.utc(2026, 12, 10, 1, 1).millisecondsSinceEpoch;
    final api = _testApi((request) {
      if (request.url.path != '/api/schedules') return {};
      expectSync(request.method, 'GET');
      scheduleReads++;
      return {
        'spray': {
          'id': 'shared',
          'run_at': runAt,
          'retry_until': runAt + 60000,
          'seconds': 5,
          'status': status,
          'reason_code': reason,
        },
      };
    });

    await tester.pumpWidget(_screen(api));
    await tester.pumpAndSettle();
    expect(find.text('08:01 · 10/12/2026 · Giờ Việt Nam'), findsOneWidget);
    expect(find.text('5 giây · Đã đặt lịch'), findsOneWidget);
    expect(find.text('Đặt lịch phun'), findsNothing);

    reason = 'PUMP_OFFLINE';
    await tester.pump(const Duration(seconds: 10));
    await tester.pumpAndSettle();
    expect(find.text('5 giây · Đang chờ thực hiện'), findsOneWidget);
    expect(find.text('Bộ bơm ngoại tuyến'), findsOneWidget);
    expect(find.text('Chờ đến 08:02 · 10/12/2026'), findsOneWidget);

    await _setLifecycleState(AppLifecycleState.paused);
    final readsBeforeResume = scheduleReads;
    status = 'skipped';
    await tester.pump(const Duration(seconds: 10));
    expect(scheduleReads, readsBeforeResume);
    await _setLifecycleState(AppLifecycleState.resumed);
    await tester.pump(const Duration(milliseconds: 100));
    await tester.pumpAndSettle();
    expect(scheduleReads, readsBeforeResume + 1);
    expect(find.text('5 giây · Đã bỏ qua'), findsOneWidget);
    await tester.pumpWidget(const SizedBox());
  });

  testWidgets(
    'An admin confirms before scheduling and can cancel the shared job',
    (tester) async {
      Json? schedule;
      final writes = <Json>[];
      final api = _testApi((request) {
        if (request.url.path == '/api/schedules') return {'spray': schedule};
        if (request.url.path != '/api/schedules/spray') return {};
        expectSync(request.method, 'PUT');
        final body = object(jsonDecode(request.body));
        writes.add(body);
        schedule = {
          'id': 'shared',
          'run_at': DateTime.utc(2026, 12, 10, 1, 1).millisecondsSinceEpoch,
          'seconds': 5,
          'status': body['action'] == 'cancel' ? 'cancelled' : 'pending',
        };
        return {'spray': schedule};
      });

      await tester.pumpWidget(_screen(api, isAdmin: true));
      await tester.pumpAndSettle();
      await tester.tap(find.widgetWithText(FilledButton, 'Đặt lịch phun'));
      await tester.pumpAndSettle();

      final save = find.widgetWithText(FilledButton, 'Lưu lịch phun');
      expect(tester.widget<FilledButton>(save).onPressed, isNull);
      expect(writes, isEmpty);
      final confirm = find.byType(CheckboxListTile);
      await tester.ensureVisible(confirm);
      await tester.tap(confirm);
      await tester.pumpAndSettle();
      await tester.tap(save);
      await tester.pumpAndSettle();
      expect(writes.single['confirmed'], true);
      expect(writes.single['seconds'], 5);
      expect(
        writes.single['run_at_local'],
        matches(r'^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$'),
      );
      expect(find.text('5 giây · Đã đặt lịch'), findsOneWidget);

      await tester.tap(find.widgetWithText(OutlinedButton, 'Hủy lịch phun'));
      await tester.pumpAndSettle();
      expect(writes.last, {'action': 'cancel', 'id': 'shared'});
      expect(find.text('5 giây · Đã hủy'), findsOneWidget);
      await tester.pumpWidget(const SizedBox());
    },
  );
}

Future<void> _setLifecycleState(AppLifecycleState state) =>
    TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger
        .handlePlatformMessage(
          'flutter/lifecycle',
          const StringCodec().encodeMessage(state.toString()),
          (_) {},
        );

GardenApi _testApi(Json Function(http.Request) handler) {
  final client = MockClient((request) async {
    final data = handler(request);
    return http.Response(
      jsonEncode(data),
      200,
      headers: {'content-type': 'application/json'},
    );
  });
  addTearDown(client.close);
  return GardenApi(
    client: client,
    storage: const FlutterSecureStorage(),
    base: Uri.https('garden.example'),
  );
}

Widget _screen(GardenApi api, {bool isAdmin = false}) => MaterialApp(
  home: Scaffold(
    body: PumpScreen(api: api, spray: true, isAdmin: isAdmin),
  ),
);
