"""Exercise the bundled SDK with normal COM activation deliberately unavailable."""
import ctypes
import os
from pathlib import Path
from ctypes import wintypes

import bridge


class ActivationContext(ctypes.Structure):
    _fields_ = [('size', wintypes.DWORD), ('flags', wintypes.DWORD),
                ('source', wintypes.LPCWSTR), ('architecture', wintypes.WORD),
                ('language', wintypes.WORD), ('directory', wintypes.LPCWSTR),
                ('resource', wintypes.LPCWSTR), ('application', wintypes.LPCWSTR),
                ('module', wintypes.HMODULE)]


def test():
    kernel = ctypes.WinDLL('kernel32', use_last_error=True)
    kernel.CreateActCtxW.restype = wintypes.HANDLE
    context = ActivationContext(ctypes.sizeof(ActivationContext), 0, str(Path('blocked.manifest').resolve()))
    handle = kernel.CreateActCtxW(ctypes.byref(context))
    if handle == ctypes.c_void_p(-1).value:
        raise ctypes.WinError(ctypes.get_last_error())
    cookie = ctypes.c_size_t()
    if not kernel.ActivateActCtx(wintypes.HANDLE(handle), ctypes.byref(cookie)):
        raise ctypes.WinError(ctypes.get_last_error())
    import comtypes.client as client
    client.gen_dir = None
    sdk = client.GetModule(os.environ['SKCOM_DLL'])
    for cls in [sdk.SKCenterLib, sdk.SKReplyLib, sdk.SKQuoteLib]:
        try:
            client.CreateObject(cls, interface=cls._com_interfaces_[0])
        except OSError as exc:
            print('Normal activation blocked:', cls.__name__, hex(exc.winerror & 0xffffffff))
        else:
            raise RuntimeError('Isolation failed: ' + cls.__name__)
    instance = bridge.Bridge()
    result = instance.dispatch({'action': 'check_component'})
    print('SKCenterLib_GetReturnCodeMessage(0):', result['apiMessage'])
    print('SKQuoteLib_IsConnected():', instance.quote.SKQuoteLib_IsConnected())
    loaded = ctypes.create_unicode_buffer(32768)
    kernel.GetModuleFileNameW(wintypes.HMODULE(instance.dll_handle._handle), loaded, len(loaded))
    if not os.path.samefile(loaded.value, os.environ['SKCOM_DLL']):
        raise RuntimeError('Unexpected DLL path')
    print('Bundled DLL verified')


if __name__ == '__main__':
    test()
