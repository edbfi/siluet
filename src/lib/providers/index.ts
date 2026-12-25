import type { Driver } from "../core/driver";
import { poyo } from "./poyo/driver";
import { toapis } from "./toapis/driver";

export const drivers: Driver[] = [poyo, toapis];
