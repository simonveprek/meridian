// The shape of a war theatre, as the story reads it. In the app these come from the three.js
// layer that draws the forces; the site has no such layer and only needs the types.
import type { LonLat } from "./sim/types";

export interface Side { id?: string; name: string; at: LonLat }
export interface Spot { theatre: string; side: 0 | 1; title: string; lonLat: LonLat }
export interface Theatre {
  id: string;
  label: string;
  target: Side;
  attacker?: Side;
  allies: Side[];
  assumedAllies?: boolean;
  from: number;
  to: number;
}
