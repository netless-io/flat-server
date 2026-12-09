import { Column, Entity, Index } from "typeorm";
import { Content } from "../Content";

export enum RoomUserSessionStatus {
    Admitted = "admitted",
    Left = "left",
    Failed = "failed",
}

@Index("room_user_sessions_history_index", ["user_uuid", "status", "is_delete", "room_uuid"])
@Entity({
    name: "room_user_sessions",
})
export class RoomUserSessionModel extends Content {
    @Index("room_user_sessions_session_uuid_uindex", {
        unique: true,
    })
    @Column({
        length: 36,
    })
    session_uuid: string;

    @Index("room_user_sessions_room_uuid_index")
    @Column({
        length: 40,
    })
    room_uuid: string;

    @Index("room_user_sessions_periodic_uuid_index")
    @Column({
        length: 40,
        default: "",
    })
    periodic_uuid: string;

    @Index("room_user_sessions_user_uuid_index")
    @Column({
        length: 40,
    })
    user_uuid: string;

    @Index("room_user_sessions_status_index")
    @Column({
        type: "enum",
        enum: [
            RoomUserSessionStatus.Admitted,
            RoomUserSessionStatus.Left,
            RoomUserSessionStatus.Failed,
        ],
        default: RoomUserSessionStatus.Admitted,
    })
    status: RoomUserSessionStatus;

    @Column({
        length: 32,
        default: "live_join",
    })
    source: string;

    @Index("room_user_sessions_admitted_at_index")
    @Column({
        type: "datetime",
        precision: 3,
        default: () => "CURRENT_TIMESTAMP(3)",
    })
    admitted_at: Date;

    @Column({
        type: "datetime",
        precision: 3,
        nullable: true,
    })
    left_at: Date | null;

    @Column({
        type: "datetime",
        precision: 3,
        nullable: true,
    })
    last_seen_at: Date | null;

    @Index("room_user_sessions_is_delete_index")
    @Column({
        default: false,
    })
    is_delete: boolean;
}
