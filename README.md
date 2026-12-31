# Roborock card

Version 1.3.8. A slim card for one Roborock robot, and a popup with your floorplan and all its controls. It uses Home Assistant's built-in [Roborock integration](https://www.home-assistant.io/integrations/roborock/), and browser_mod for the popup. Without browser_mod, the controls open under the row instead.

## Install with HACS

1. In HACS, open **⋮ > Custom repositories**, add `https://github.com/chrisgamblen/roborock-card` and choose the type **Dashboard**.
2. Download **Roborock Card** and refresh the browser.
3. If your dashboard resources are kept in YAML, also add `/hacsfiles/roborock-card/roborock-card.js` as a `module` resource. Otherwise HACS adds it for you.

To install by hand instead, copy `roborock-card.js` to `/config/www/roborock-card/` and add `/local/roborock-card/roborock-card.js` as a JavaScript module under **Settings > Dashboards > ⋮ > Resources**.

## Add the card

```yaml
type: custom:roborock-card
entity: vacuum.my_robot
plan: /local/floorplan/ground.json   # optional
show_rooms: true                     # optional
```

Without `plan`, the popup lists the rooms as buttons.

## The slim card

- Tap the row to open the popup.
- Tap one or more rooms to pick them. The button then says how many, such as **Clean 3 rooms**, and the line under the name lists them. With none picked, it cleans the whole floor.
- **Clean** asks first: tap **Confirm** within 5 seconds to start. Without the second tap, nothing is sent and your picks stay.
- Pause, resume, dock and find act at once.
- Pause and Dock appear as soon as a clean is sent, before Home Assistant has noticed that the robot is moving.

- The icon shows the robot on its dock with a green glow when it's home, pulsing while it charges, and from above when it's out. The robot's model and what its dock can do decide the drawing.

## Inside a floorplan card

Another card can hold this one and show the robot on its own floorplan:

```js
const bar = document.createElement("roborock-card");
bar.setAttribute("inside", "");                       // no card frame, a divider on top
bar.setConfig({ type: "custom:roborock-card", entity: "vacuum.my_robot", plan: "/local/floorplan/ground.json", show_rooms: true });
bar.hass = hass;                                      // on every update
card.append(bar);
bar.onFloorplan(shadowRoot, plan);                    // each time the floorplan has been drawn again
```

The shadow root needs four elements, in the plan's own units: `#wrap` around everything, `#svg` with the floorplan, `#lights` inside it, below the walls, and `#ov`, an SVG on top for the labels. The robot then shows where it is, or on its dock. The path button dims the lights and shows the path and the finished rooms.

## The popup

- Pick rooms with the buttons or on the plan, then tap **Clean**. With none picked, it cleans the whole floor.
- With the mop fitted, choose the mop route and water level, unless the job is vacuum only. If a route or level is set room by room in the Roborock app, it says so, and picking one here replaces that.
- While it cleans, the plan shows its path and position, and ticks the rooms its path has covered, as on a floorplan card. A room it only drives through gets no tick. The picture comes from Roborock about every 30 seconds.
- When docked, the last path stays on the plan, faded, with the robot on its dock.
- Service, dock and settings show only what Home Assistant has for that robot.

## Options

| Option | Default | What it does |
| --- | --- | --- |
| `entity` | required | The vacuum entity |
| `plan` | none | A floorplan file, see below |
| `show_rooms` | `false` | `true` for a row of all rooms, or a list such as `[kitchen, hall]` |
| `name` | from Home Assistant, without "Roborock" | Name on the card |
| `camera` | none | A camera entity, which adds a Camera button to the popup |
| `rooms` | matched by name | Only if a room isn't matched: plan room id, then the Roborock name, such as `loo: Downstairs WC` |
| `path` | `true` | `false` hides the path |
| `path_width` | `1.25` | Thickness of the path's lines in pixels, from 0.25 to 10 |
| `align` | automatic | Only if the path doesn't line up: `x`, `y`, `scale`, `rotate` |
| `popup` | none | Extra browser_mod popup options |

`show_rooms` uses the robot's own room names from the Roborock app.

## The plan file

A JSON file with the walls as one SVG path and each room as a list of corner points, all in the same units:

```json
{
  "walls": "M0,0 L400,0 L400,10 L0,10 Z M0,0 L10,0 L10,300 L0,300 Z M200,0 L210,0 L210,220 L200,220 Z",
  "rooms": [
    { "id": "kitchen", "label": [100, 150], "pts": [[10, 10], [200, 10], [200, 290], [10, 290]] },
    { "id": "living", "pts": [[210, 10], [390, 10], [390, 290], [210, 290]] }
  ]
}
```

- `walls` can only use the path commands `M`, `L` and `Z`, in capitals. The drawing's size is worked out from it.
- `id` is matched to the robot's room names, so `living` matches "Living Room".
- `furniture` is optional: units and furniture, drawn faintly so the gaps in the path make sense, and used to line the path up. Each is a rectangle, `{ "x": 20, "y": 20, "w": 60, "h": 180 }`, or a shape, `{ "pts": [[20, 20], …] }`, with optional `holes`.
- `treads` is optional: stair treads as lines, `[x1, y1, x2, y2]`.
- `label` is where the name goes, and defaults to the middle of the room.

## If the path doesn't appear

The card lines the path up by comparing Roborock's map with the plan: the rooms both have, the walls and furniture the robot saw, and a path that can't go through walls. Where the rooms lie in one line, it lines up each doorway separately, so it copes with a plan that has one room drawn too long or too short. Floor it saw behind a solid wall but never drove on is ignored. It needs at least two matching rooms. If it can't do that reliably, it leaves the path off and shows the robot's room instead. The integration's options must keep **Show rooms** on, and **Show walls** makes the match much closer.
