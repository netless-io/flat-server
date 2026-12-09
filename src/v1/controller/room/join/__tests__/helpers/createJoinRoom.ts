import { JoinRoom } from "../..";
import { Logger } from "../../../../../../logger";
import { ClassroomResources } from "../../../../../../constants/Config";

export const createJoinRoom = (roomUUID: string, userUUID: string): JoinRoom => {
    const logger = new Logger<any>("test", {}, []);
    return new JoinRoom({
        logger,
        req: {
            headers: { "x-internal-token": ClassroomResources.billing_internal_token },
            body: {
                uuid: roomUUID,
            },
            user: {
                userUUID,
            },
        },
        reply: {},
    } as any);
};
