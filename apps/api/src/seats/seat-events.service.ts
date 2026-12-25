import { EventEmitter } from "node:events";
import { Injectable } from "@nestjs/common";
import { nextSequence, type SeatChange, type SeatEventMessage } from "./seat-sequence";

// The one place seat changes are announced. Services call publish()
// after their transaction has committed, never inside it, so a
// rolled-back change is never broadcast. The gateway listens to the
// emitter and sends each message to the event's room.
//
// This is in-process only, which is fine for one API instance. With
// several instances the emitter would have to become Redis pub/sub,
// or a client on another instance would miss the update.
@Injectable()
export class SeatEventsService {
  private readonly emitter = new EventEmitter();
  private readonly sequences = new Map<string, number>();

  sequenceFor(eventId: string): number {
    return this.sequences.get(eventId) ?? 0;
  }

  publish(eventId: string, changes: SeatChange[], serverTime: Date): SeatEventMessage {
    const sequence = nextSequence(this.sequenceFor(eventId));
    this.sequences.set(eventId, sequence);
    const message: SeatEventMessage = {
      type: "seats-changed",
      eventId,
      sequence,
      changes,
      serverTime: serverTime.toISOString(),
    };
    this.emitter.emit("seats-changed", message);
    return message;
  }

  onChanges(listener: (message: SeatEventMessage) => void): void {
    this.emitter.on("seats-changed", listener);
  }
}
