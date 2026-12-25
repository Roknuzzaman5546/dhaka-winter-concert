import { Injectable, Logger } from "@nestjs/common";
import { JwtService } from "@nestjs/jwt";
import {
  OnGatewayConnection,
  OnGatewayDisconnect,
  OnGatewayInit,
  SubscribeMessage,
  WebSocketGateway,
  WebSocketServer,
} from "@nestjs/websockets";
import type { Server, Socket } from "socket.io";
import { SeatEventsService } from "./seat-events.service";

// Live seat map. A client connects with its JWT (in the `token`
// cookie, sent with the handshake when withCredentials is on, or in
// handshake.auth.token) and joins one room per event with
// "join-event" { eventId }. Every seat change is then sent to that
// room as "seats-changed" { type, eventId, sequence, changes,
// serverTime }. The client re-fetches the snapshot whenever the
// sequence jumps, so a missed message cannot leave a stale map.
@WebSocketGateway({
  cors: { origin: "http://localhost:3000", credentials: true },
})
@Injectable()
export class SeatsGateway implements OnGatewayInit, OnGatewayConnection, OnGatewayDisconnect {
  @WebSocketServer()
  server!: Server;

  private readonly logger = new Logger(SeatsGateway.name);

  constructor(
    private readonly jwt: JwtService,
    private readonly seatEvents: SeatEventsService,
  ) {}

  afterInit(): void {
    this.seatEvents.onChanges((message) => {
      this.server.to(`event:${message.eventId}`).emit("seats-changed", message);
    });
  }

  handleConnection(client: Socket): void {
    const token = this.tokenFromHandshake(client);
    if (!token) {
      client.disconnect();
      return;
    }
    try {
      const payload = this.jwt.verify(token) as { sub: string; email: string; role: string };
      client.data.user = { id: payload.sub, email: payload.email, role: payload.role };
    } catch {
      client.disconnect();
    }
  }

  handleDisconnect(client: Socket): void {
    this.logger.debug(`Socket disconnected: ${client.id}`);
  }

  @SubscribeMessage("join-event")
  handleJoin(client: Socket, data: { eventId?: string }): { eventId: string; sequence: number } | null {
    if (!data?.eventId || typeof data.eventId !== "string") return null;
    client.join(`event:${data.eventId}`);
    return { eventId: data.eventId, sequence: this.seatEvents.sequenceFor(data.eventId) };
  }

  private tokenFromHandshake(client: Socket): string | null {
    const authToken = (client.handshake.auth as { token?: unknown } | undefined)?.token;
    if (typeof authToken === "string" && authToken.length > 0) return authToken;
    const cookie = client.handshake.headers.cookie ?? "";
    const match = /(?:^|;\s*)token=([^;]+)/.exec(cookie);
    return match ? decodeURIComponent(match[1]) : null;
  }
}
