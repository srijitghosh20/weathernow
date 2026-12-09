import functools
import http.server
import os
import socketserver
import sys
import urllib.parse

PROJECT_DIR = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, PROJECT_DIR)

import lambda_function  # noqa: E402


class WeatherNowHandler(http.server.SimpleHTTPRequestHandler):
    def do_GET(self):
        parsed = urllib.parse.urlparse(self.path)
        if parsed.path == "/api/weather":
            raw_params = urllib.parse.parse_qs(parsed.query)
            query_params = {k: v[0] for k, v in raw_params.items() if v}
            event = {
                "requestContext": {"http": {"method": "GET"}},
                "headers": {"origin": self.headers.get("Origin", "")},
                "queryStringParameters": query_params,
            }
            res = lambda_function.lambda_handler(event, None)
            status = int(res.get("statusCode", 500))
            headers = res.get("headers") or {}
            body = (res.get("body") or "").encode("utf-8")

            self.send_response(status)
            for k, v in headers.items():
                self.send_header(k, v)
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)
            return

        return super().do_GET()

    def do_OPTIONS(self):
        parsed = urllib.parse.urlparse(self.path)
        if parsed.path == "/api/weather":
            event = {
                "requestContext": {"http": {"method": "OPTIONS"}},
                "headers": {"origin": self.headers.get("Origin", "")},
            }
            res = lambda_function.lambda_handler(event, None)
            self.send_response(int(res.get("statusCode", 200)))
            for k, v in (res.get("headers") or {}).items():
                self.send_header(k, v)
            self.end_headers()
            return
        self.send_response(405)
        self.end_headers()


class ReusableTCPServer(socketserver.ThreadingMixIn, socketserver.TCPServer):
    allow_reuse_address = False
    daemon_threads = True


if __name__ == "__main__":
    port = int(os.environ.get("PORT", "8080"))
    handler = functools.partial(WeatherNowHandler, directory=PROJECT_DIR)
    with ReusableTCPServer(("127.0.0.1", port), handler) as httpd:
        print(f"WeatherNow local server running at http://127.0.0.1:{port}", flush=True)
        httpd.serve_forever()

