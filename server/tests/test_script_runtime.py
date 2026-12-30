import unittest

from server.script_runtime import QuickJSRuntime


class ScriptSandboxTest(unittest.TestCase):
    def test_scripts_have_no_clock_randomness_or_host_globals(self):
        """The reference host's sandbox matches the engine's, so script results are deterministic.
        参考宿主沙箱与引擎一致，脚本结果可复现。"""
        runtime = QuickJSRuntime()
        for body in ("return Date.now();", "return new Date().getTime();", "return Math.random();",
                     "return typeof setTimeout === 'function' ? setTimeout(function () {}, 0) : (function () { throw new Error('no timers'); })();"):
            with self.subTest(body=body):
                result = runtime(f"function run(input) {{ {body} }}", {}, 100)
                self.assertEqual(result["status"], "error", result)
        self.assertEqual(runtime("function run(input) { return input.a + 1; }", {"a": 1}, 100)["status"], "ok")


if __name__ == "__main__":
    unittest.main()
