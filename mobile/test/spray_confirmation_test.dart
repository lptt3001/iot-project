import 'dart:convert';

import 'package:flutter_secure_storage/flutter_secure_storage.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' as http;
import 'package:http/testing.dart';
import 'package:material_ui/material_ui.dart';
import 'package:ptit_garden/garden_api.dart';
import 'package:ptit_garden/garden_screens.dart';

void main() {
  testWidgets('Manual spray sends a command only after confirming the area', (
    tester,
  ) async {
    final commands = <Map<String, dynamic>>[];
    final client = MockClient((request) async {
      if (request.method == 'POST' && request.url.path == '/api/pumps/spray') {
        commands.add(jsonDecode(request.body) as Map<String, dynamic>);
      }
      final data = request.url.path == '/api/spray/settings'
          ? <String, dynamic>{'available': true}
          : <String, dynamic>{
              'online': true,
              'spray': [],
              'irrigation': [],
              'spray_demo_available': true,
              'spray_guard': {'allows_start': true},
            };
      return http.Response(
        jsonEncode(data),
        200,
        headers: {'content-type': 'application/json'},
      );
    });
    addTearDown(client.close);
    final api = GardenApi(
      client: client,
      storage: const FlutterSecureStorage(),
      base: Uri.https('garden.example'),
    );

    await tester.pumpWidget(
      MaterialApp(
        home: Scaffold(body: PumpScreen(api: api, spray: true, isAdmin: true)),
      ),
    );
    await tester.pumpAndSettle();
    final start = find.widgetWithText(FilledButton, 'Phun thử');
    final confirm = find.widgetWithText(FilledButton, 'Bật bơm phun');
    final checkbox = find.byType(CheckboxListTile);
    await tester.ensureVisible(start);
    await tester.enterText(find.byType(TextField), '9');
    await tester.pump();
    await tester.tap(start);
    await tester.pumpAndSettle();
    expect(tester.widget<FilledButton>(confirm).onPressed, isNull);
    expect(
      find.descendant(
        of: find.byType(AlertDialog),
        matching: find.textContaining('giây'),
      ),
      findsNothing,
    );
    expect(commands, isEmpty);

    await tester.tap(checkbox);
    await tester.pumpAndSettle();
    expect(tester.widget<FilledButton>(confirm).onPressed, isNotNull);
    await tester.tap(find.text('Hủy'));
    await tester.pumpAndSettle();
    expect(commands, isEmpty);

    await tester.tap(start);
    await tester.pumpAndSettle();
    expect(tester.widget<CheckboxListTile>(checkbox).value, isFalse);
    expect(tester.widget<FilledButton>(confirm).onPressed, isNull);
    await tester.tap(checkbox);
    await tester.pumpAndSettle();
    await tester.tap(confirm);
    await tester.pumpAndSettle();
    expect(commands, [
      {'action': 'start', 'seconds': 9, 'confirmed': true},
    ]);
    await tester.pumpWidget(const SizedBox());
  });
}
