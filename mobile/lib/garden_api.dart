import 'dart:async';
import 'dart:convert';
import 'dart:typed_data';

import 'package:flutter_secure_storage/flutter_secure_storage.dart';
import 'package:http/http.dart' as http;

typedef Json = Map<String, dynamic>;

Json object(Object? value) => value is Json ? value : {};
List<Json> rows(Object? value) =>
    value is List ? value.whereType<Json>().toList() : [];

class GardenException implements Exception {
  const GardenException(this.status, this.message);
  final int status;
  final String message;
  @override
  String toString() => message;
}

class GardenApi {
  GardenApi({required this.client, required this.storage, required this.base}) {
    if (base.scheme != 'https' ||
        !base.hasAuthority ||
        base.userInfo.isNotEmpty) {
      throw ArgumentError('GARDEN_API_ORIGIN phải là URL HTTPS.');
    }
    sessionKey = 'session:${base.origin}';
  }

  final http.Client client;
  final FlutterSecureStorage storage;
  final Uri base;
  late final String sessionKey;
  String? _cookie;
  void Function()? onSessionExpired;

  Future<Json?> restore() async {
    _cookie = await storage.read(key: sessionKey);
    if (_cookie == null) return null;
    try {
      return await get('/api/dashboard');
    } on GardenException catch (error) {
      if (error.status == 401) return null;
      rethrow;
    }
  }

  Future<Json> login(String username, String password) async {
    final response = await _request(
      'POST',
      '/api/login',
      body: {'username': username, 'password': password},
      includeSession: false,
    );
    final cookie = response.headers['set-cookie']?.split(';').first;
    if (cookie == null ||
        !RegExp(r'^__Host-ptit_session=[A-Za-z0-9_-]+$').hasMatch(cookie)) {
      throw const GardenException(502, 'Máy chủ không trả về phiên hợp lệ.');
    }
    _cookie = cookie;
    try {
      final dashboard = await get('/api/dashboard');
      final account = object(dashboard['account']);
      if (account['username'] is! String ||
          !['admin', 'member'].contains(account['role'])) {
        throw const GardenException(
          502,
          'Không xác định được quyền tài khoản.',
        );
      }
      await storage.write(key: sessionKey, value: cookie);
      return dashboard;
    } catch (_) {
      try {
        await logout();
      } catch (_) {
        // The original login error is more useful to the caller.
      }
      rethrow;
    }
  }

  Future<void> logout() async {
    try {
      if (_cookie != null) await _request('POST', '/api/logout');
    } finally {
      _cookie = null;
      await storage.delete(key: sessionKey);
    }
  }

  Future<Json> get(String path, {Map<String, String>? query}) =>
      json('GET', path, query: query);

  Future<Uint8List> image(String id) async =>
      (await _request('GET', '/media/${Uri.encodeComponent(id)}')).bodyBytes;

  Future<Json> json(
    String method,
    String path, {
    Json? body,
    Map<String, String>? query,
  }) async => object(
    jsonDecode(
      utf8.decode(
        (await _request(method, path, body: body, query: query)).bodyBytes,
      ),
    ),
  );

  Future<http.Response> _request(
    String method,
    String path, {
    Json? body,
    Map<String, String>? query,
    bool includeSession = true,
  }) async {
    final cookie = includeSession ? _cookie : null;
    final uri = base.replace(path: path, queryParameters: query, fragment: '');
    final request = http.Request(method, uri)..followRedirects = false;
    request.headers['Accept'] = 'application/json';
    if (cookie != null) request.headers['Cookie'] = cookie;
    if (method != 'GET') request.headers['X-Garden-Request'] = '1';
    if (body != null) {
      request.headers['Content-Type'] = 'application/json';
      request.body = jsonEncode(body);
    }
    final http.Response response;
    try {
      response = await client
          .send(request)
          .then(http.Response.fromStream)
          .timeout(const Duration(seconds: 12));
    } on TimeoutException {
      throw const GardenException(0, 'Máy chủ phản hồi quá chậm.');
    } on http.ClientException {
      throw const GardenException(0, 'Không kết nối được với PTIT Garden.');
    }
    if (response.statusCode >= 200 && response.statusCode < 300) {
      return response;
    }
    if (response.statusCode == 401 && cookie != null && _cookie == cookie) {
      _cookie = null;
      await storage.delete(key: sessionKey);
      onSessionExpired?.call();
    }
    String? detail;
    try {
      final value = object(
        jsonDecode(utf8.decode(response.bodyBytes)),
      )['detail'];
      if (value is String) detail = value;
    } on FormatException {
      // A proxy can return HTML when service is unavailable.
    }
    throw GardenException(
      response.statusCode,
      detail ?? 'Yêu cầu thất bại (${response.statusCode}).',
    );
  }
}
