//! Synthetic calibrated world (`global-mvp-v1`).
//!
//! The data is synthetic and labelled as such. It is built to be plausible (Taiwan dominates
//! electronics, Russia and Saudi Arabia energy, ...) and, crucially, internally consistent:
//! production volumes are solved from final demand with a Leontief fixed point, so every
//! node's baseline output equals the sum of its baseline outbound flows and every input
//! requirement equals the sum of its inbound flows. The baseline is therefore a steady state.

use std::collections::BTreeMap;

use crate::geo::haversine_km;
use crate::model::{
    AgentKind, AgentSpec, Chokepoint, Commodity, Country, Sector, SectorNode, TradeEdge,
    TransportMode, World,
};

pub const WORLD_ID: &str = "global-mvp-v1";
pub const DATASET_VERSION: &str = "global-mvp-v1.0.0-synthetic";

/// Producer "export strength" per commodity (synthetic, relative).
const PRODUCERS: &[(Sector, &[(&str, f64)])] = &[
    (
        Sector::Energy,
        &[
            ("SAU", 5.0),
            ("RUS", 5.0),
            ("USA", 3.5),
            ("ROW", 6.0),
            ("NLD", 1.2),
            ("BRA", 1.0),
            ("CHN", 1.0),
            ("FRA", 0.6),
            ("IND", 0.5),
            ("DEU", 0.4),
            ("CZE", 0.2),
        ],
    ),
    (
        Sector::Metals,
        &[
            ("CHN", 6.0),
            ("ROW", 4.0),
            ("RUS", 2.0),
            ("BRA", 2.0),
            ("IND", 1.5),
            ("JPN", 1.0),
            ("KOR", 1.0),
            ("DEU", 1.0),
            ("USA", 0.8),
            ("CZE", 0.2),
        ],
    ),
    (
        Sector::Electronics,
        &[
            ("TWN", 6.0),
            ("CHN", 6.0),
            ("KOR", 4.0),
            ("JPN", 2.0),
            ("ROW", 2.5),
            ("USA", 1.5),
            ("DEU", 0.5),
        ],
    ),
    (
        Sector::Automotive,
        &[
            ("DEU", 5.0),
            ("JPN", 4.0),
            ("CHN", 3.0),
            ("KOR", 2.0),
            ("USA", 2.0),
            ("CZE", 1.5),
            ("FRA", 1.0),
            ("ROW", 1.0),
            ("IND", 0.6),
            ("BRA", 0.4),
        ],
    ),
    (
        Sector::Agrifood,
        &[
            ("USA", 4.0),
            ("BRA", 4.0),
            ("ROW", 4.0),
            ("FRA", 2.0),
            ("NLD", 2.0),
            ("RUS", 1.5),
            ("IND", 1.0),
            ("CHN", 1.0),
        ],
    ),
    (
        Sector::ConsumerGoods,
        &[
            ("CHN", 8.0),
            ("ROW", 4.0),
            ("IND", 1.5),
            ("DEU", 1.0),
            ("USA", 1.0),
            ("JPN", 0.5),
            ("KOR", 0.4),
            ("CZE", 0.3),
        ],
    ),
];

/// Leontief input coefficients: units of input per unit of output.
fn input_coefficients(sector: Sector) -> &'static [(&'static str, f64)] {
    match sector {
        Sector::Energy | Sector::Households => &[],
        Sector::Metals => &[("energy", 0.25)],
        Sector::Electronics => &[("metals", 0.15), ("energy", 0.10)],
        Sector::Automotive => &[("metals", 0.25), ("electronics", 0.20), ("energy", 0.08)],
        Sector::Agrifood => &[("energy", 0.12)],
        Sector::ConsumerGoods => &[
            ("electronics", 0.10),
            ("metals", 0.08),
            ("agrifood", 0.05),
            ("energy", 0.08),
        ],
    }
}

/// Household final demand per unit of economic weight.
const FINAL_DEMAND_MIX: &[(&str, f64)] = &[
    ("energy", 3.0),
    ("agrifood", 6.0),
    ("consumer_goods", 7.0),
    ("automotive", 3.0),
    ("electronics", 3.0),
];

/// Maximum share of a commodity sourced domestically by a strong home producer.
fn home_bias(sector: Sector) -> f64 {
    match sector {
        Sector::Metals => 0.45,
        Sector::Electronics => 0.25,
        Sector::Energy | Sector::Automotive | Sector::Households => 0.55,
        Sector::Agrifood => 0.65,
        Sector::ConsumerGoods => 0.35,
    }
}

/// Spare production capacity above baseline.
fn capacity_headroom(sector: Sector) -> f64 {
    match sector {
        Sector::Energy => 0.08,
        Sector::Metals => 0.12,
        Sector::Electronics | Sector::Agrifood => 0.10,
        Sector::Automotive => 0.20,
        Sector::ConsumerGoods => 0.25,
        Sector::Households => 0.0,
    }
}

/// Share of intercontinental flow shipped by air freight.
fn air_share(sector: Sector) -> f64 {
    match sector {
        Sector::Electronics => 0.35,
        Sector::ConsumerGoods => 0.08,
        _ => 0.0,
    }
}

fn safety_days(sector: Sector) -> f64 {
    match sector {
        Sector::Households => 7.0,
        // Just-in-time automotive plants keep thin buffers of high-value parts.
        Sector::Automotive => 6.0,
        Sector::ConsumerGoods => 8.0,
        Sector::Electronics => 10.0,
        _ => 12.0,
    }
}

const MAX_FOREIGN_SUPPLIERS: usize = 3;
const CANDIDATE_SUPPLIERS: usize = 2;
const MIN_FOREIGN_SHARE: f64 = 0.07;
pub const OUTPUT_BUFFER_DAYS: f64 = 3.0;

fn countries() -> Vec<Country> {
    let c = |id: &str, name: &str, region: &str, lat, lon, pop, weight| Country {
        id: id.into(),
        name: name.into(),
        region: region.into(),
        lat,
        lon,
        population_millions: pop,
        economic_weight: weight,
        is_aggregate: id == "ROW",
    };
    vec![
        c("BRA", "Brazil", "south_america", -14.2, -51.9, 216.0, 2.1),
        c("CHN", "China", "east_asia", 35.9, 104.2, 1410.0, 18.0),
        c("CZE", "Czechia", "europe", 49.8, 15.5, 10.9, 0.35),
        c("DEU", "Germany", "europe", 51.2, 10.4, 84.0, 4.5),
        c("FRA", "France", "europe", 46.6, 2.2, 68.0, 3.0),
        c("IND", "India", "south_asia", 21.0, 78.0, 1430.0, 3.8),
        c("JPN", "Japan", "east_asia", 36.2, 138.3, 124.0, 4.5),
        c("KOR", "South Korea", "east_asia", 36.5, 127.9, 51.7, 1.8),
        c("NLD", "Netherlands", "europe", 52.1, 5.3, 17.9, 1.1),
        c(
            "ROW",
            "Rest of World",
            "rest_of_world",
            2.0,
            21.0,
            4600.0,
            31.0,
        ),
        c("RUS", "Russia", "russia", 55.8, 37.6, 144.0, 2.0),
        c("SAU", "Saudi Arabia", "middle_east", 23.9, 45.1, 36.0, 1.1),
        c("TWN", "Taiwan", "east_asia", 23.7, 121.0, 23.5, 0.8),
        c(
            "USA",
            "United States",
            "north_america",
            39.8,
            -98.6,
            335.0,
            25.0,
        ),
    ]
}

fn chokepoints() -> Vec<Chokepoint> {
    let c = |id: &str, name: &str, lat, lon| Chokepoint {
        id: id.into(),
        name: name.into(),
        lat,
        lon,
    };
    vec![
        c("bab_el_mandeb", "Bab-el-Mandeb", 12.6, 43.3),
        c("bosporus", "Bosporus", 41.1, 29.0),
        c("gibraltar", "Strait of Gibraltar", 35.95, -5.6),
        c("hormuz", "Strait of Hormuz", 26.6, 56.3),
        c("malacca", "Strait of Malacca", 2.5, 101.0),
        c("panama", "Panama Canal", 9.1, -79.7),
        c("suez", "Suez Canal", 30.6, 32.3),
    ]
}

fn commodities() -> Vec<Commodity> {
    let unit = "normalized units/day (synthetic, reference prices)";
    let c = |id: &str, name: &str| Commodity {
        id: id.into(),
        name: name.into(),
        unit: unit.into(),
        baseline_price: 1.0,
    };
    vec![
        c("agrifood", "Agriculture & food"),
        c("automotive", "Vehicles & parts"),
        c("consumer_goods", "Consumer goods"),
        c("electronics", "Electronics & semiconductors"),
        c("energy", "Energy (oil, gas, power)"),
        c("metals", "Metals & mining"),
    ]
}

/// Sea route chokepoints between two regions, in travel order from `from` to `to`.
fn sea_route(from: &str, to: &str) -> Vec<&'static str> {
    fn forward(a: &str, b: &str) -> Option<Vec<&'static str>> {
        let r: &[&str] = match (a, b) {
            ("east_asia", "europe") => &["malacca", "bab_el_mandeb", "suez", "gibraltar"],
            ("south_asia", "europe" | "north_america") => &["bab_el_mandeb", "suez", "gibraltar"],
            ("middle_east", "europe" | "north_america") => {
                &["hormuz", "bab_el_mandeb", "suez", "gibraltar"]
            }
            ("middle_east", "east_asia") => &["hormuz", "malacca"],
            ("middle_east", "south_asia" | "south_america") => &["hormuz"],
            ("east_asia", "south_asia") => &["malacca"],
            ("russia", "east_asia") => &["bosporus", "suez", "bab_el_mandeb", "malacca"],
            ("russia", "south_asia") => &["bosporus", "suez", "bab_el_mandeb"],
            ("russia", "middle_east") => &["bosporus", "suez"],
            ("russia", "north_america" | "south_america") => &["bosporus", "gibraltar"],
            _ => return None,
        };
        Some(r.to_vec())
    }
    if let Some(r) = forward(from, to) {
        return r;
    }
    if let Some(mut r) = forward(to, from) {
        r.reverse();
        return r;
    }
    Vec::new()
}

struct Lane {
    mode: TransportMode,
    lead_time_days: u32,
    unit_cost: f64,
    distance_km: f64,
    chokepoints: Vec<String>,
}

fn base_lane(from: &Country, to: &Country, sector: Sector) -> Lane {
    let distance = haversine_km((from.lat, from.lon), (to.lat, to.lon));
    let europe = |c: &Country| c.region == "europe";
    if from.id == to.id {
        return Lane {
            mode: TransportMode::Domestic,
            lead_time_days: 1,
            unit_cost: 0.01,
            distance_km: 0.0,
            chokepoints: vec![],
        };
    }
    if europe(from) && europe(to) {
        let rail = sector == Sector::Metals;
        return Lane {
            mode: if rail {
                TransportMode::Rail
            } else {
                TransportMode::Road
            },
            lead_time_days: if rail { 3 } else { 2 },
            unit_cost: 0.02,
            distance_km: distance,
            chokepoints: vec![],
        };
    }
    if from.region == "russia" && europe(to) {
        let pipeline = sector == Sector::Energy;
        return Lane {
            mode: if pipeline {
                TransportMode::Pipeline
            } else {
                TransportMode::Rail
            },
            lead_time_days: if pipeline { 3 } else { 5 },
            unit_cost: if pipeline { 0.015 } else { 0.03 },
            distance_km: distance,
            chokepoints: vec![],
        };
    }
    let chokepoints = if from.is_aggregate || to.is_aggregate {
        vec![]
    } else {
        sea_route(&from.region, &to.region)
            .into_iter()
            .map(String::from)
            .collect()
    };
    let sea_km = distance * 1.35;
    Lane {
        mode: TransportMode::Sea,
        lead_time_days: (sea_km / 650.0).round() as u32 + 4,
        unit_cost: 0.03 + sea_km / 400_000.0,
        distance_km: sea_km,
        chokepoints,
    }
}

fn air_lane(from: &Country, to: &Country) -> Lane {
    let distance = haversine_km((from.lat, from.lon), (to.lat, to.lon));
    Lane {
        mode: TransportMode::Air,
        lead_time_days: if distance > 8000.0 { 3 } else { 2 },
        unit_cost: 0.15,
        distance_km: distance,
        chokepoints: vec![],
    }
}

fn node_id(country: &str, sector: Sector) -> String {
    format!("{country}:{}", sector.as_str())
}

fn edge_id(supplier: &str, buyer: &str, commodity: &str, mode: TransportMode) -> String {
    format!("{supplier}>{buyer}:{commodity}:{}", mode.as_str())
}

struct Sourcing {
    /// (supplier country, share), shares sum to 1.
    suppliers: Vec<(String, f64)>,
    /// Alternative supplier countries, best first.
    candidates: Vec<String>,
}

fn sourcing(buyer: &Country, sector: Sector, countries: &[Country]) -> Sourcing {
    let producers = PRODUCERS
        .iter()
        .find(|(s, _)| *s == sector)
        .map_or(&[][..], |(_, p)| p);
    let weight = |id: &str| producers.iter().find(|(c, _)| *c == id).map(|(_, w)| *w);
    let home = weight(&buyer.id).map_or(0.0, |w| home_bias(sector) * (w / 1.5).min(1.0));

    let mut foreign: Vec<(String, f64)> = producers
        .iter()
        .filter(|(c, _)| *c != buyer.id)
        .filter_map(|(c, w)| {
            let other = countries.iter().find(|x| x.id == *c)?;
            let d = haversine_km((buyer.lat, buyer.lon), (other.lat, other.lon));
            let bloc = if other.region == buyer.region && buyer.region == "europe" {
                2.0
            } else {
                1.0
            };
            Some(((*c).to_string(), w * bloc / (1.0 + d / 4000.0)))
        })
        .collect();
    foreign.sort_by(|a, b| b.1.total_cmp(&a.1).then_with(|| a.0.cmp(&b.0)));

    let mut chosen: Vec<(String, f64)> = foreign
        .iter()
        .take(MAX_FOREIGN_SUPPLIERS)
        .cloned()
        .collect();
    let mut candidates: Vec<String> = foreign
        .iter()
        .skip(MAX_FOREIGN_SUPPLIERS)
        .take(CANDIDATE_SUPPLIERS)
        .map(|(c, _)| c.clone())
        .collect();
    let foreign_total = 1.0 - home;
    loop {
        let sum: f64 = chosen.iter().map(|(_, s)| s).sum();
        let weakest = chosen
            .iter()
            .position(|(_, s)| s / sum * foreign_total < MIN_FOREIGN_SHARE);
        match weakest {
            Some(i) if chosen.len() > 1 => {
                let (c, _) = chosen.remove(i);
                candidates.insert(0, c);
            }
            _ => break,
        }
    }
    let sum: f64 = chosen.iter().map(|(_, s)| s).sum();
    let mut suppliers = Vec::new();
    if home > 0.0 {
        suppliers.push((buyer.id.clone(), home));
    }
    for (c, s) in chosen {
        suppliers.push((c, s / sum * foreign_total));
    }
    candidates.truncate(CANDIDATE_SUPPLIERS);
    Sourcing {
        suppliers,
        candidates,
    }
}

fn producer_countries(sector: Sector) -> Vec<&'static str> {
    PRODUCERS
        .iter()
        .find(|(s, _)| *s == sector)
        .map(|(_, p)| p.iter().map(|(c, _)| *c).collect())
        .unwrap_or_default()
}

fn agents() -> Vec<AgentSpec> {
    let a = |id: &str, name: &str, kind, nodes: &[&str], objectives: &[&str]| AgentSpec {
        id: id.into(),
        name: name.into(),
        kind,
        controlled_node_ids: nodes.iter().map(|s| (*s).to_string()).collect(),
        objectives: objectives.iter().map(|s| (*s).to_string()).collect(),
        decision_interval_ticks: 7,
    };
    let keep_running = "Keep production running at baseline volume";
    let continuity = "Avoid running out of any input; prefer reliable suppliers";
    vec![
        a(
            "agent-cze-auto",
            "Czech carmaker",
            AgentKind::Manufacturer,
            &["CZE:automotive"],
            &[keep_running, continuity],
        ),
        a(
            "agent-deu-auto",
            "German carmaker",
            AgentKind::Manufacturer,
            &["DEU:automotive"],
            &[keep_running, continuity],
        ),
        a(
            "agent-usa-auto",
            "US carmaker",
            AgentKind::Manufacturer,
            &["USA:automotive"],
            &[keep_running, continuity],
        ),
        a(
            "agent-chn-consumer",
            "Chinese consumer goods maker",
            AgentKind::Supplier,
            &["CHN:consumer_goods"],
            &[
                "Fulfil export orders",
                "Secure electronics and metals inputs",
            ],
        ),
        a(
            "agent-kor-elec",
            "Korean chipmaker",
            AgentKind::Supplier,
            &["KOR:electronics"],
            &[
                "Fulfil orders from carmakers and device makers",
                "Use spare capacity when competitors fail",
            ],
        ),
        a(
            "agent-twn-elec",
            "Taiwanese chip foundry",
            AgentKind::Supplier,
            &["TWN:electronics"],
            &["Fulfil orders", "Recover output quickly after disruptions"],
        ),
        a(
            "agent-eu-retail",
            "European retail distributor",
            AgentKind::Retailer,
            &[
                "CZE:households",
                "DEU:households",
                "FRA:households",
                "NLD:households",
            ],
            &[
                "Keep shelves stocked before Christmas",
                "Avoid price spikes for consumers",
            ],
        ),
        a(
            "agent-global-logistics",
            "Global freight forwarder",
            AgentKind::Logistics,
            &[
                "CZE:automotive",
                "DEU:automotive",
                "USA:automotive",
                "CZE:households",
                "DEU:households",
                "FRA:households",
                "NLD:households",
                "USA:households",
            ],
            &[
                "Minimise delivery delays for clients",
                "Switch transport mode (sea/air) when a lane is disrupted",
            ],
        ),
    ]
}

/// Build the synthetic calibrated world.
pub fn synthetic_world() -> World {
    let countries = countries();
    let country = |id: &str| {
        countries
            .iter()
            .find(|c| c.id == id)
            .expect("known country")
    };

    // 1. Producer nodes and final demand.
    let mut producers: Vec<(String, Sector)> = Vec::new();
    for sector in Sector::PRODUCERS {
        for c in producer_countries(sector) {
            producers.push((c.to_string(), sector));
        }
    }
    let final_demand: BTreeMap<String, BTreeMap<String, f64>> = countries
        .iter()
        .map(|c| {
            let fd = FINAL_DEMAND_MIX
                .iter()
                .map(|(com, per)| ((*com).to_string(), per * c.economic_weight))
                .collect();
            (c.id.clone(), fd)
        })
        .collect();

    // 2. Sourcing shares per (buyer country, commodity).
    let mut shares: BTreeMap<(String, Sector), Sourcing> = BTreeMap::new();
    for c in &countries {
        for sector in Sector::PRODUCERS {
            shares.insert((c.id.clone(), sector), sourcing(c, sector, &countries));
        }
    }

    // 3. Leontief fixed point: x = A x + f routed through sourcing shares.
    let mut output: BTreeMap<(String, Sector), f64> = producers
        .iter()
        .map(|(c, s)| ((c.clone(), *s), 0.0))
        .collect();
    for _ in 0..500 {
        let mut demand: BTreeMap<(String, Sector), f64> = BTreeMap::new();
        for c in &countries {
            for (com, q) in &final_demand[&c.id] {
                let sector = Sector::parse(com).expect("commodity is a sector");
                *demand.entry((c.id.clone(), sector)).or_default() += q;
            }
        }
        for ((c, s), x) in &output {
            for (com, coef) in input_coefficients(*s) {
                let sector = Sector::parse(com).expect("commodity is a sector");
                *demand.entry((c.clone(), sector)).or_default() += coef * x;
            }
        }
        let mut next: BTreeMap<(String, Sector), f64> = producers
            .iter()
            .map(|(c, s)| ((c.clone(), *s), 0.0))
            .collect();
        for ((buyer, sector), d) in &demand {
            for (supplier, share) in &shares[&(buyer.clone(), *sector)].suppliers {
                *next
                    .get_mut(&(supplier.clone(), *sector))
                    .expect("supplier is a producer") += share * d;
            }
        }
        let delta: f64 = output.iter().map(|(k, v)| (next[k] - v).abs()).sum();
        output = next;
        if delta < 1e-12 {
            break;
        }
    }

    // 4. Nodes.
    let mut nodes: Vec<SectorNode> = Vec::new();
    for ((c, sector), x) in &output {
        let reqs: BTreeMap<String, f64> = input_coefficients(*sector)
            .iter()
            .map(|(k, v)| ((*k).to_string(), *v))
            .collect();
        let days = safety_days(*sector);
        let com = sector.as_str().to_string();
        let mut inventory: BTreeMap<String, f64> = reqs
            .iter()
            .map(|(k, coef)| (k.clone(), coef * x * days))
            .collect();
        inventory.insert(com.clone(), x * OUTPUT_BUFFER_DAYS);
        nodes.push(SectorNode {
            id: node_id(c, *sector),
            country_id: c.clone(),
            sector: *sector,
            output_commodity: Some(com),
            baseline_daily_output: *x,
            max_daily_capacity: x * (1.0 + capacity_headroom(*sector)),
            input_requirements: reqs,
            final_demand: BTreeMap::new(),
            initial_inventory: inventory,
            safety_stock_days: days,
        });
    }
    for c in &countries {
        let fd = final_demand[&c.id].clone();
        let days = safety_days(Sector::Households);
        nodes.push(SectorNode {
            id: node_id(&c.id, Sector::Households),
            country_id: c.id.clone(),
            sector: Sector::Households,
            output_commodity: None,
            baseline_daily_output: 0.0,
            max_daily_capacity: 0.0,
            input_requirements: BTreeMap::new(),
            initial_inventory: fd.iter().map(|(k, v)| (k.clone(), v * days)).collect(),
            final_demand: fd,
            safety_stock_days: days,
        });
    }
    nodes.sort_by(|a, b| a.id.cmp(&b.id));

    // 5. Edges: active sourcing relations plus candidate alternatives.
    let supplier_output = |c: &str, s: Sector| output.get(&(c.to_string(), s)).copied();
    let mut edges: Vec<TradeEdge> = Vec::new();
    let mut push_edge = |sup: &Country,
                         buyer_node: &str,
                         sector: Sector,
                         lane: Lane,
                         flow: f64,
                         cap: f64,
                         enabled: bool| {
        let supplier_id = node_id(&sup.id, sector);
        edges.push(TradeEdge {
            id: edge_id(&supplier_id, buyer_node, sector.as_str(), lane.mode),
            supplier_id,
            buyer_id: buyer_node.to_string(),
            commodity_id: sector.as_str().to_string(),
            mode: lane.mode,
            baseline_daily_flow: flow,
            daily_capacity: cap,
            lead_time_days: lane.lead_time_days,
            unit_transport_cost: lane.unit_cost,
            enabled,
            distance_km: lane.distance_km,
            chokepoints: lane.chokepoints,
        });
    };
    for node in &nodes {
        let buyer = country(&node.country_id);
        for (com, need) in node.baseline_input_use() {
            if need <= 0.0 {
                continue;
            }
            let sector = Sector::parse(&com).expect("commodity is a sector");
            let src = &shares[&(buyer.id.clone(), sector)];
            for (sup_id, share) in &src.suppliers {
                let sup = country(sup_id);
                let flow = share * need;
                let lane = base_lane(sup, buyer, sector);
                let intercontinental = lane.mode == TransportMode::Sea;
                let air = if intercontinental {
                    air_share(sector)
                } else {
                    0.0
                };
                let surge = if lane.mode == TransportMode::Domestic {
                    1.5
                } else {
                    1.2
                };
                if air > 0.0 {
                    let a = air_lane(sup, buyer);
                    push_edge(
                        sup,
                        &node.id,
                        sector,
                        a,
                        flow * air,
                        flow * air * surge,
                        true,
                    );
                    push_edge(
                        sup,
                        &node.id,
                        sector,
                        lane,
                        flow * (1.0 - air),
                        flow * (1.0 - air) * surge,
                        true,
                    );
                } else {
                    let can_fly = intercontinental && sector == Sector::Electronics;
                    push_edge(sup, &node.id, sector, lane, flow, flow * surge, true);
                    if can_fly {
                        push_edge(
                            sup,
                            &node.id,
                            sector,
                            air_lane(sup, buyer),
                            0.0,
                            flow * 0.5,
                            false,
                        );
                    }
                }
            }
            for cand in &src.candidates {
                let Some(out) = supplier_output(cand, sector) else {
                    continue;
                };
                let sup = country(cand);
                let lane = base_lane(sup, buyer, sector);
                let cap = (0.15 * out).min(0.5 * need);
                push_edge(sup, &node.id, sector, lane, 0.0, cap, false);
            }
        }
    }
    edges.sort_by(|a, b| a.id.cmp(&b.id));
    edges.dedup_by(|a, b| a.id == b.id);

    World {
        id: WORLD_ID.into(),
        name: "Global MVP (synthetic)".into(),
        version: DATASET_VERSION.into(),
        description: "14 economies including an aggregated Rest of World, 6 producing sectors and \
                      household final demand. Synthetic, internally consistent calibration."
            .into(),
        synthetic: true,
        start_date: "2026-10-01".into(),
        countries,
        commodities: commodities(),
        chokepoints: chokepoints(),
        nodes,
        edges,
        agents: agents(),
        data_notes: vec![
            "SYNTHETIC DATA: values are illustrative and must not be read as real economic statistics.".into(),
            "Production volumes are solved from final demand with a Leontief fixed point, so the baseline is a steady state.".into(),
            "Sourcing shares: home bias by sector, foreign suppliers weighted by export strength and a distance gravity term; top 4 foreign suppliers kept.".into(),
            "Units are normalized daily volumes in reference prices; prices are relative indices (1.0 = baseline).".into(),
            "Lead times: domestic 1 day, intra-EU road 2 / rail 3, Russian pipelines 3, air 2-3, sea from route distance at 650 km/day + 4 port days.".into(),
            "Inventories start at safety-stock targets (households 7 days, automotive 6, consumer goods 8, electronics 10, others 12) and pipelines are pre-filled with in-transit shipments.".into(),
        ],
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn world_is_sorted_and_unique() {
        let w = synthetic_world();
        assert!(w.nodes.windows(2).all(|p| p[0].id < p[1].id));
        assert!(w.edges.windows(2).all(|p| p[0].id < p[1].id));
    }

    #[test]
    fn flows_balance_with_production() {
        let w = synthetic_world();
        for node in w.nodes.iter().filter(|n| !n.is_household()) {
            let out: f64 = w
                .edges
                .iter()
                .filter(|e| e.supplier_id == node.id && e.enabled)
                .map(|e| e.baseline_daily_flow)
                .sum();
            let rel = (out - node.baseline_daily_output).abs() / node.baseline_daily_output;
            assert!(
                rel < 1e-6,
                "{}: out {out} vs output {}",
                node.id,
                node.baseline_daily_output
            );
        }
        for node in &w.nodes {
            for (com, need) in node.baseline_input_use() {
                let inflow: f64 = w
                    .edges
                    .iter()
                    .filter(|e| e.buyer_id == node.id && e.commodity_id == com && e.enabled)
                    .map(|e| e.baseline_daily_flow)
                    .sum();
                assert!((inflow - need).abs() / need < 1e-9, "{} {com}", node.id);
            }
        }
    }

    #[test]
    fn every_edge_references_existing_nodes() {
        let w = synthetic_world();
        for e in &w.edges {
            assert!(w.node(&e.supplier_id).is_some(), "{}", e.supplier_id);
            assert!(w.node(&e.buyer_id).is_some(), "{}", e.buyer_id);
            assert!(e.daily_capacity > 0.0, "{}", e.id);
        }
        for a in &w.agents {
            for n in &a.controlled_node_ids {
                assert!(w.node(n).is_some(), "{n}");
            }
        }
    }
}
