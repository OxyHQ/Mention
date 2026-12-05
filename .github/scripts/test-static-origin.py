# A static origin for the capture and wait tests: <port> <directory> [name served as HTML]
import http.server, sys
from urllib.parse import quote, unquote


class H(http.server.SimpleHTTPRequestHandler):
    def do_GET(self):
        # Like Workers static assets: only the percent-encoded path serves a file.
        # quote() already encodes CR and LF; stripped as well so a request cannot split the header.
        canonical = quote(unquote(self.path), safe="/!~*'()?=").replace('\r', '').replace('\n', '')
        if canonical != self.path:
            self.send_response(307)
            self.send_header('Location', canonical)
            self.end_headers()
            return
        super().do_GET()

    def guess_type(self, path):
        return 'text/html' if len(sys.argv) > 3 and path.endswith(sys.argv[3]) else super().guess_type(path)


http.server.test(HandlerClass=lambda *a, **k: H(*a, directory=sys.argv[2], **k), port=int(sys.argv[1]), bind='127.0.0.1')
