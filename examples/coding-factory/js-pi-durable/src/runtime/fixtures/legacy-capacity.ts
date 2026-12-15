import { CapacityObject as BaseCapacity } from "../capacity-object.ts";
import capacity from "./legacy-capacity.json" with { type: "json" };

export class CapacityObject extends BaseCapacity {
  async loadOldQueue() {
    await this.ctx.storage.put("state", capacity);
  }
}
