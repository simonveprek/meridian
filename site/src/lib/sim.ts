// What the landing page simulates: a handful of scenarios on the in-browser stand-in engine.
import { HORIZON, runAll } from "@/engine/sim/engine";
import { interpret } from "@/engine/sim/interpret";
import { PRESETS } from "@/engine/sim/scenarios";
import { world } from "@/engine/sim/world";
import type { LonLat, RunSet, WorldEvent } from "@/engine/sim/types";
import { deliveryEstimate, type DeliveryEstimate } from "@/engine/estimate";
import { engineStory, sceneBeats, withScene, type Story } from "@/engine/story";
import type { Theatre } from "@/engine/theatre";

export { HORIZON, world };

export interface Scenario {
  id: string;
  title: string;
  short: string;
  blurb: string;
  events: () => WorldEvent[];
  war?: [attacker: string, target: string];
}

/** Cross-border lanes whose supplier and buyer countries satisfy the test. */
const lanes = (pick: (supplier: string, buyer: string) => boolean) =>
  world.edges
    .filter((e) => {
      const s = world.nodes[e.supplier].countryId;
      const b = world.nodes[e.buyer].countryId;
      return s !== b && pick(s, b);
    })
    .map((e) => e.id);

export const SCENARIOS: Scenario[] = [
  {
    id: "taiwan",
    war: ["CHN", "TWN"],
    title: "War over Taiwan, and a gift on order",
    short: "Taiwan war + gift",
    blurb: "China attacks Taiwan while a Christmas gift ordered from China is on its way to Czechia.",
    events: () => {
      const taiwan = lanes((s, b) => s === "TWN" || b === "TWN");
      return [
        {
          id: "ev-taiwan",
          title: "China attacks Taiwan",
          sourceText: "I ordered a Christmas gift from China to Czechia and China attacks Taiwan",
          startTick: 5,
          endTickExclusive: HORIZON,
          provenance: "hypothetical",
          effects: [
            { targetType: "sector", targetIds: ["TWN:electronics"], metric: "production_capacity", multiplier: 0.45, label: "Hsinchu electronics" },
            { targetType: "trade_edge", targetIds: taiwan, metric: "trade_capacity", multiplier: 0.35, label: "Taiwan's trade" },
            { targetType: "trade_edge", targetIds: taiwan, metric: "lead_time", multiplier: 2, label: "Taiwan's trade" },
            { targetType: "trade_edge", targetIds: lanes((s) => s === "CHN"), metric: "trade_capacity", multiplier: 0.7, label: "China's exports (sanctions)" },
          ],
          assumptions: ["The war lasts to the end of the 90 days.", "Sanctions cut China's exports to 70%. All magnitudes are scenario settings, not forecasts."],
        },
      ];
    },
  },
  ...PRESETS.map((p) => ({ id: p.id, title: p.title, short: p.title, blurb: p.blurb, events: () => p.events(world) })),
];

export const EXAMPLES = [
  "China attacks Taiwan and I ordered a Christmas gift from China",
  "The Suez Canal closes for a month",
  "Chip plants in Taiwan shut down for 6 weeks",
];

/** The stand-in for the interpreter: keyword rules, plus the war scenario the page is built around. */
export function read(text: string): Scenario | string {
  const low = text.toLowerCase();
  if (/taiwan/.test(low) && /(attack|invad|invasion|war\b|blockad)/.test(low)) {
    return { ...SCENARIOS[0], events: () => SCENARIOS[0].events().map((e) => ({ ...e, sourceText: text })) };
  }
  const { event, note } = interpret(world, text, 0);
  if (!event) return note;
  return { id: `typed-${event.id}`, title: event.title, short: event.title, blurb: text, events: () => [{ ...event, sourceText: text }] };
}

export interface Sim {
  scenario: Scenario;
  events: WorldEvent[];
  runSet: RunSet;
  estimate: DeliveryEstimate | null;
  story: Story;
  /** Where the shock starts, for the camera. */
  origin: LonLat | null;
}

export function simulate(scenario: Scenario): Sim {
  const events = scenario.events();
  const runSet = runAll(world, events);
  const estimate = deliveryEstimate(world, runSet, events);
  const side = (id: string) => {
    const c = world.countryById.get(id)!;
    return { id, name: c.name, at: c.coordinates };
  };
  const theatres: Theatre[] = scenario.war
    ? [{ id: events[0].id, label: events[0].title, attacker: side(scenario.war[0]), target: side(scenario.war[1]), allies: [], from: events[0].startTick, to: events[0].endTickExclusive }]
    : [];
  const scene = sceneBeats(world, theatres, [], events, estimate, HORIZON);
  const story = withScene(engineStory(world, runSet, "adaptive"), scene.beats, scene.ending, scene.opening);
  const origin = story.beats.find((b) => b.kind === "title")?.lonLat ?? null;
  return { scenario, events, runSet, estimate, story, origin };
}
