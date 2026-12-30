import asyncio
import unittest

from server import app as app_module
from server.app import ClientDisconnected, run_cancellable
from server.script_runtime import OperationCancelled


class DisconnectedRequest:
    async def is_disconnected(self) -> bool:
        return True


class CancellationTest(unittest.TestCase):
    def setUp(self):
        app_module.service.initialize()

    def test_a_worker_that_stops_on_cancel_answers_499(self):
        """A disconnected client gets 499 when the worker stops by raising OperationCancelled.
        客户端断开且工作线程以 OperationCancelled 退出时返回 499。"""
        def operation(deadline):
            while not deadline.cancelled:
                pass
            raise OperationCancelled()

        with self.assertRaises(ClientDisconnected):
            asyncio.run(run_cancellable(DisconnectedRequest(), operation))


if __name__ == "__main__":
    unittest.main()
