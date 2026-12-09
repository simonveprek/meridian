//! JSON helpers for frames.

use serde_json::{Map, Value};

use crate::dto::FrameDetail;

/// Round all floating point numbers to `decimals` places (keeps payloads small).
pub fn round_floats(v: &mut Value, decimals: i32) {
    let factor = 10f64.powi(decimals);
    match v {
        Value::Number(n) if n.is_f64() => {
            if let Some(f) = n.as_f64() {
                let r = (f * factor).round() / factor;
                if let Some(num) = serde_json::Number::from_f64(r) {
                    *n = num;
                }
            }
        }
        Value::Array(a) => a.iter_mut().for_each(|x| round_floats(x, decimals)),
        Value::Object(o) => o.values_mut().for_each(|x| round_floats(x, decimals)),
        _ => {}
    }
}

fn pick(obj: &Value, keys: &[&str]) -> Value {
    let mut m = Map::new();
    if let Value::Object(o) = obj {
        for k in keys {
            if let Some(v) = o.get(*k) {
                m.insert((*k).to_string(), v.clone());
            }
        }
    }
    Value::Object(m)
}

const LITE_NODE: &[&str] = &[
    "id",
    "status",
    "production",
    "productionIndex",
    "limitedBy",
    "price",
    "fulfillment",
    "effectiveCapacity",
];
const LITE_EDGE: &[&str] = &[
    "id",
    "enabled",
    "flow",
    "flowIndex",
    "inTransit",
    "disrupted",
    "leadTimeDays",
    "effectiveCapacity",
];

/// Project a stored (full) frame to the requested detail level.
pub fn frame_view(frame: Value, detail: FrameDetail) -> Value {
    if detail == FrameDetail::Full {
        return frame;
    }
    let mut out = frame;
    if let Value::Object(o) = &mut out {
        if let Some(Value::Array(nodes)) = o.get("nodes") {
            let lite: Vec<Value> = nodes.iter().map(|n| pick(n, LITE_NODE)).collect();
            o.insert("nodes".into(), Value::Array(lite));
        }
        if let Some(Value::Array(edges)) = o.get("edges") {
            let lite: Vec<Value> = edges.iter().map(|e| pick(e, LITE_EDGE)).collect();
            o.insert("edges".into(), Value::Array(lite));
        }
    }
    out
}

pub fn now() -> String {
    jiff::Timestamp::now()
        .strftime("%Y-%m-%dT%H:%M:%S%.3fZ")
        .to_string()
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn rounds_nested_floats_only() {
        let mut v = json!({ "a": 1.234_567_89, "b": [2.000_001, 3], "c": "x" });
        round_floats(&mut v, 3);
        assert_eq!(v, json!({ "a": 1.235, "b": [2.0, 3], "c": "x" }));
    }

    #[test]
    fn lite_view_drops_heavy_fields() {
        let f = json!({ "tick": 1, "nodes": [{ "id": "A", "inventory": {"x": 1.0}, "status": "ok" }], "edges": [] });
        let lite = frame_view(f, FrameDetail::Lite);
        assert_eq!(lite["nodes"][0], json!({ "id": "A", "status": "ok" }));
    }
}
