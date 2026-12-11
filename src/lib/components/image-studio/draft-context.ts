import { createContext } from "svelte";
import type { ImageDraftMemory } from "#lib/shared/image-studio/composer-draft.ts";

export const [getImageDraftContext, setImageDraftContext] = createContext<ImageDraftMemory>();
