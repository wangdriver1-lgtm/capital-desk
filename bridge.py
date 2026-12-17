"""Windows SKCOM bridge. JSON-lines over stdin/stdout; all COM work stays on one STA.

Requires the official, registered SKCOM.dll and same-bitness Python + comtypes.
Implements login + domestic quote subscriptions; never submits real orders.
"""
import json
import os
import queue
import sys
import threading
import time
from datetime import datetime, timezone

requests = queue.Queue()


def portable_object(library, coclass, interface):
    import ctypes
    from comtypes import GUID
    from comtypes.server import IClassFactory

    factory = ctypes.POINTER(IClassFactory)()
    get_factory = library.DllGetClassObject
    get_factory.argtypes = [ctypes.POINTER(GUID), ctypes.POINTER(GUID),
                            ctypes.POINTER(ctypes.POINTER(IClassFactory))]
    get_factory.restype = ctypes.HRESULT
    get_factory(coclass._reg_clsid_, IClassFactory._iid_, ctypes.byref(factory))
    return factory.CreateInstance(interface=interface)


def registered_skcom():
    import winreg
    # SKCenterLib, in the registry view matching this Python process.
    key = r'SOFTWARE\Classes\CLSID\{AC30BAB5-194A-4515-A8D3-6260749F8577}\InprocServer32'
    try:
        with winreg.OpenKey(winreg.HKEY_LOCAL_MACHINE, key) as entry:
            path = os.path.expandvars(winreg.QueryValueEx(entry, None)[0].strip('"'))
    except OSError:
        bits = 64 if sys.maxsize > 2**32 else 32
        raise ValueError(f'找不到 {bits} 位元的群益 SKCenterLib 註冊資料。請確認 Python 與已註冊的 SKCOM 位元相同，或以 -SkcomDll 指定路徑。') from None
    if os.path.basename(path).lower() != 'skcom.dll' or not os.path.isfile(path):
        raise ValueError('Windows 註冊位置找不到 SKCOM.dll。請確認元件資料夾仍在原處，或重新註冊。')
    return path


def read_requests():
    for line in sys.stdin:
        try:
            requests.put(json.loads(line))
        except (ValueError, TypeError):
            pass
    requests.put(None)


class Bridge:
    def __init__(self):
        self.ready = False
        self.connected = False
        self.quotes = {}
        self.symbols = []
        self.subscription_pending = False
        self.subscription_error = None
        self.failures = 0
        self.last_failure = 0
        self.initialized = False
        self.monitor_code = None
        self.connection_code = None

    def initialize(self):
        if self.initialized:
            return
        if sys.platform != 'win32':
            raise ValueError('SKCOM 僅支援 Windows 電腦。')
        dll = os.environ.get('SKCOM_DLL') or registered_skcom()
        if not dll or not os.path.isfile(dll):
            raise ValueError('請設定 SKCOM_DLL 為已註冊的群益 SKCOM.dll 完整路徑。')
        try:
            import ctypes
            # Keep the directory handle alive for the COM server's sibling DLLs.
            self.dll_directory = os.add_dll_directory(os.path.dirname(dll))
            self.dll_handle = ctypes.WinDLL(dll)
            import comtypes.client as client
            portable = os.environ.get('CAPITAL_PORTABLE') == '1'
            if portable:
                client.gen_dir = None
            sk = client.GetModule(dll)
            self.client, self.sk = client, sk
            def create(coclass, interface):
                if portable:
                    return portable_object(self.dll_handle, coclass, interface)
                return client.CreateObject(coclass, interface=interface)

            self.center = create(sk.SKCenterLib, sk.ISKCenterLib)
            self.reply = create(sk.SKReplyLib, sk.ISKReplyLib)
            self.quote = create(sk.SKQuoteLib, sk.ISKQuoteLib)
            self.reply_events = client.GetEvents(self.reply, ReplyEvents(), interface=sk.SKReplyLib._outgoing_interfaces_[0])
            self.quote_events = client.GetEvents(self.quote, QuoteEvents(self), interface=sk.SKQuoteLib._outgoing_interfaces_[0])
            self.initialized = True
        except ImportError:
            raise ValueError('缺少 comtypes，請執行 py -m pip install -r requirements.txt。') from None
        except OSError as exc:
            if getattr(exc, 'winerror', None) == 4551:
                raise ValueError('Windows 應用程式控制原則封鎖 SKCOM.dll（錯誤 4551）。即使已註冊元件，仍無法載入；請洽群益提供相容且受信任的元件。') from None
            raise ValueError('無法載入 SKCOM 或相依 DLL。請確認元件與 Python 位元相符，並保留官方套件中的相依檔案。') from None
        except Exception:
            if os.environ.get('CAPITAL_PORTABLE') == '1':
                raise ValueError('無法啟用內建群益元件。請在命令列執行 CapitalDesk-Portable.exe --self-test 檢查。') from None
            raise ValueError('無法載入 SKCOM。請確認 DLL 已註冊，且 Python 與 DLL 的 32/64 位元一致。') from None

    def check(self, code, operation):
        if int(code) != 0:
            message = self.center.SKCenterLib_GetReturnCodeMessage(int(code))
            raise ValueError(f'{operation}失敗 [{code}]：{message}')

    def login(self, request):
        self.initialize()
        if self.ready:
            raise ValueError('已有登入工作階段，請先切回示範模式中斷連線。')
        if self.failures >= 5:
            raise ValueError('登入已失敗 5 次，請重新啟動本機服務後再試。')
        if time.monotonic() - self.last_failure < 5:
            raise ValueError('登入失敗後須等待至少 5 秒，請稍後再試。')
        try:
            code = self.center.SKCenterLib_Login(request['userId'], request['password'])
        finally:
            request.pop('password', None)
        if code != 0:
            self.failures += 1
            self.last_failure = time.monotonic()
            self.check(code, '登入')
        self.ready = True
        try:
            self.monitor_code = int(self.quote.SKQuoteLib_EnterMonitorLONG())
        except Exception:
            self.monitor_code = None
        return self.status()

    def status(self):
        if self.ready:
            # IsConnected: 0 disconnected, 1 connected, 2 downloading.
            state = int(self.quote.SKQuoteLib_IsConnected())
            if state != 1:
                self.connected = False
        return {'loggedIn': self.ready, 'loginCode': 0 if self.ready else None,
                'connected': self.connected, 'monitorCode': self.monitor_code,
                'connectionCode': self.connection_code,
                'message': ('帳戶登入成功；行情連線就緒。' if self.connected else
                            '帳戶登入成功；行情尚未就緒。') if self.ready else '尚未登入群益。'}

    def subscribe(self, request):
        if not self.ready:
            raise ValueError('請先登入群益 API。')
        self.symbols = request['symbols']
        self.subscription_pending = True
        self.subscription_error = None
        if self.connected:
            self.flush_subscription()
        return {'subscribed': self.symbols, 'pending': self.subscription_pending}

    def flush_subscription(self):
        # comtypes returns [out page, retval] for the official [in,out] page parameter.
        result = self.quote.SKQuoteLib_RequestStocks(1, ','.join(self.symbols))
        code = result[-1] if isinstance(result, (tuple, list)) else result
        self.check(code, '訂閱行情')
        self.subscription_pending = False

    def quote_update(self, market, index):
        stock = self.sk.SKSTOCK()
        result = self.quote.SKQuoteLib_GetStockByIndex(market, index, stock)
        if isinstance(result, (tuple, list)):
            stock, code = result
        else:
            code = result
        if code != 0:
            return
        code_text = str(stock.bstrStockNo).strip()
        if code_text not in self.symbols:
            return
        factor = 10 ** stock.sDecimal
        def price(value):
            return value / factor if value > 0 else None
        self.quotes[code_text] = {
            'code': code_text, 'name': stock.bstrStockName or code_text,
            'price': price(stock.nClose), 'reference': price(stock.nRef),
            'open': price(stock.nOpen), 'high': price(stock.nHigh),
            'low': price(stock.nLow), 'volume': stock.nTQty,
            'updatedAt': datetime.now(timezone.utc).isoformat(),
        }

    def dispatch(self, request):
        action = request['action']
        if action == 'check_component':
            self.initialize()
            if os.environ.get('CAPITAL_PORTABLE') == '1':
                message = self.center.SKCenterLib_GetReturnCodeMessage(0)
                if not message:
                    raise ValueError('群益元件未回傳狀態訊息。')
                return {'ready': True, 'apiMessage': message}
            return {'ready': True}
        if action == 'login':
            return self.login(request)
        if action == 'status':
            return self.status()
        if action == 'subscribe':
            return self.subscribe(request)
        if action == 'quotes':
            if self.subscription_error:
                raise ValueError(self.subscription_error)
            return {'connected': self.connected, 'quotes': list(self.quotes.values())}
        raise ValueError('不支援的操作。')


class ReplyEvents:
    def OnReplyMessage(self, user_id, message):
        # Required by SKCOM even for quote-only login. Do not expose account messages.
        return -1


class QuoteEvents:
    def __init__(self, bridge):
        self.bridge = bridge

    def OnConnection(self, kind, code):
        self.bridge.connection_code = int(code)
        if kind == 3003:  # SK_SUBJECT_STOCKS_READY
            self.bridge.connected = True
            if self.bridge.subscription_pending:
                try:
                    self.bridge.flush_subscription()
                except Exception as exc:
                    self.bridge.subscription_error = str(exc)
        elif kind in (3002, 3021):
            self.bridge.connected = False

    def OnNotifyQuote(self, market, index):
        try:
            self.bridge.quote_update(market, index)
        except Exception:
            self.bridge.subscription_error = '群益報價回傳格式不符，請確認 SKCOM 版本與官方 Python 範例。'


def main():
    # All COM objects, calls, callbacks and the Windows message pump share this thread.
    threading.Thread(target=read_requests, daemon=True).start()
    bridge = Bridge()
    while True:
        try:
            request = requests.get(timeout=0.02)
        except queue.Empty:
            request = False
        if request is None:
            break
        if request:
            response = {'id': request.get('id')}
            try:
                response['result'] = bridge.dispatch(request)
            except ValueError as exc:
                response['error'] = str(exc)
            except Exception:
                response['error'] = '群益元件呼叫失敗。請檢查 DLL、API 權限與官方版本文件。'
            finally:
                request.pop('password', None)
            print(json.dumps(response, ensure_ascii=True), flush=True)
        if bridge.initialized:
            bridge.client.PumpEvents(0.01)


if __name__ == '__main__':
    main()
