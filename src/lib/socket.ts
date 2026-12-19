import { io, type Socket } from 'socket.io-client';
import { useAuthStore } from '../store/useAuthStore.ts';

let socket: Socket | null = null;

export function getSocket(): Socket {
  if (!socket) {
    socket = io({
      transports: ['websocket', 'polling'],
      autoConnect: true,
    });

    socket.on('connect', () => {
      useAuthStore.getState().setSocketConnected(true);
      const token = useAuthStore.getState().token;
      if (token) {
        socket?.emit('auth:identify', token);
      }
    });

    socket.on('disconnect', () => {
      useAuthStore.getState().setSocketConnected(false);
    });
  }
  return socket;
}

export function identifySocket(token: string | null): void {
  const s = getSocket();
  if (token && s.connected) {
    s.emit('auth:identify', token);
  }
}
