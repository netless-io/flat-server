import { Column, Entity, Index } from "typeorm";
import { Content } from "../Content";

@Entity({
    name: "room_records",
})
export class RoomRecordModel extends Content {
    @Index("room_records_room_uuid_index")
    @Column({
        length: 40,
    })
    room_uuid: string;

    @Column({
        type: "datetime",
        precision: 3,
        comment: "room record begin time",
    })
    begin_time: Date;

    @Column({
        type: "datetime",
        precision: 3,
        comment: "room record end time",
    })
    end_time: Date;

    @Column({
        // 8 more bits for redundancy
        length: 40,
        comment: "agora record id",
        default: "",
    })
    agora_sid: string;

    @Column({ length: 64, default: "" })
    recording_channel_name: string;

    @Index("room_records_classroom_resource_profile_index")
    @Column({
        length: 64,
    })
    classroom_resource_profile_key: string;

    @Index("room_records_agora_resource_id_index")
    @Column({
        length: 512,
        charset: "ascii",
        collation: "ascii_bin",
        default: "",
    })
    agora_resource_id: string;

    @Column({
        type: "smallint",
        nullable: true,
    })
    max_visible_slots: number | null;

    @Column({
        length: 32,
        default: "legacy",
    })
    recording_status: string;

    @Column({
        length: 191,
        default: "",
    })
    recording_storage_bucket: string;

    @Column({
        length: 191,
        default: "",
    })
    recording_storage_prefix: string;

    @Index("room_records_is_delete_index")
    @Column({
        default: false,
    })
    is_delete: boolean;
}
