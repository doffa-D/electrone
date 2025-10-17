"""IPC server for communication with clients."""

import socket
import json
import time
import threading
from logger_setup import get_logger
from config import IPC_PORT

logger = get_logger(__name__)

# Global variables for IPC
ipc_clients = []
ipc_lock = threading.Lock()


def ipc_server():
    """Listens for client connections and adds them to a list."""
    try:
        with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as s:
            s.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
            s.bind(('127.0.0.1', IPC_PORT))
            s.listen()
            print(f"[IPC] Server listening on port {IPC_PORT}")
            logger.info(f"IPC server listening on port {IPC_PORT}")
            while True:
                try:
                    conn, addr = s.accept()
                    logger.info(f"IPC client connected: {addr}")
                    with ipc_lock:
                        ipc_clients.append(conn)
                    
                    # Send ready status to client immediately
                    try:
                        ready_msg = json.dumps({"status": "ready", "port": IPC_PORT, "timestamp": time.time()}, ensure_ascii=False) + '\n'
                        conn.send(ready_msg.encode('utf-8'))
                        logger.info("Sent ready status to client")
                    except Exception as send_error:
                        logger.error(f"Failed to send ready status: {send_error}")
                        
                except Exception as e:
                    logger.error(f"Error accepting connection: {e}")
                    print(f"[IPC ERROR] Error accepting connection: {e}")
                    break
    except Exception as e:
        logger.error(f"IPC server failed to start: {e}")
        print(f"[IPC ERROR] Server failed to start: {e}")


def send_to_clients(data):
    """Sends data to all connected IPC clients."""
    if not ipc_clients:
        return

    # Compact JSON to reduce payload size on the hot path
    json_data = json.dumps(data, ensure_ascii=False, separators=(',', ':')) + '\n'
    data_bytes = json_data.encode('utf-8')
    
    disconnected_clients = []
    with ipc_lock:
        for client in ipc_clients:
            try:
                client.sendall(data_bytes)
            except (socket.error, BrokenPipeError) as e:
                logger.error(f"This is error: {e}")
                
                disconnected_clients.append(client)

        # Remove disconnected clients from the list
        for client in disconnected_clients:
            ipc_clients.remove(client)


