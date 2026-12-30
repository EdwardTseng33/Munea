# CI 專用（資安檢測 L3 自我驗證）：中間人收到的請求一律就地回 204，不往真主機送。
# 這樣對照組連得上與否只取決於「手機信不信任中間人的憑證」，不受外部網路影響；
# 自家主機若有綁定，會在 TLS 握手就被 App 拒絕，根本到不了這裡。
from mitmproxy import http


def request(flow: http.HTTPFlow) -> None:
    flow.response = http.Response.make(204, b"", {"x-l3-self-verify": "local"})
