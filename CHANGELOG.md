# Changelog

## v1.3.8

- When a robot loses its place and draws part of its path outside the building, that part is left out, and the rest still lines up with the plan.
- A parked robot that has lost its place is drawn on its dock, where it was last seen parked.

## v1.3.7

- The path lines up when the robot has mapped a space that isn't there, such as a reflection in a mirror, even if the wall in front of it is partly or completely missing from its map. The card finds where to cut by trying it against the floorplan, and remembers the cut that fits.
- "Parts" is now "Service", and "Parts due" is "Service due".

## v1.3.6

- Every progress line is 2px, in the popup and on the slim card, as it already was on a floorplan card.

## v1.3.5

- With rooms picked, the button says how many: "Clean 1 room", "Clean 3 rooms". The line under the name lists them.
- Selected buttons, picked rooms and Clean keep the normal text colour. The tint and outline show what is selected.
- Pause, Dock and the path button stay in the same place while the robot heads home. The path button is now on the far right.
- "Carry on" and "Stop here" are now "Resume" and "Pause".
- Finished rooms look the same in the popup as on a floorplan card: a green tint, a tick above the name and a dimmer path.
- The card opens at its full size, with the rooms from last time, instead of growing when the list arrives.
- Buttons glide to their new width, and switching to the camera is smooth.
- Room buttons on the slim card are 44px tall to tap.
- The popup's text sizes follow the theme, and its buttons are updated in place, which is lighter on wall tablets.

## v1.3.4

- Picking a room cleans it even when the robot lists it under a different number than its map does. Before, the robot set off and went straight back to its dock.
- On a floorplan card, the robot and dock are the same size on every floor. They were larger on a small floor, which is drawn at a larger scale.

## v1.3.3

- The path also lines up when the Roborock app lists a room under a different number than its map does, which can happen after merging or renaming rooms.

## v1.3.2

- The path is drawn as thin, smooth lines, equally thick on every floorplan. Before, it was a picture that grew with the plan, so it looked heavier on some floors than on others.
- New option `path_width` sets the thickness in pixels. The default is 1.25.

## v1.3.1

- The path lines up again when a room has no name in the Roborock app. Home Assistant leaves such a room out, so the card now works out which one it is from the map.
- That room gets its tick on the floorplan too. It can't be picked until it has a name.

## v1.3.0

- The card can sit inside a floorplan card, as a bar along the bottom. The floorplan then shows the robot where it is, or on its dock, and lights up the rooms you pick.
- A path button on that bar dims the lights and shows the path, the room being cleaned and a tick on each finished room.
- Pick several rooms on the card, then tap Clean and Confirm. Without the second tap, nothing is sent and your picks stay.
- Clean turns green once you've picked rooms, and so does the question before it starts. Amber now only means that something needs attention.
- The line across a washing station, seen from above, is fainter.

## v1.2.0

- No frame around the rooms you pick on the floorplan. With a keyboard, the room you are on still gets an outline.

## v0.1.11

- No thick white border around the card while the dashboard loads.
- The popup opens with its room names at the right size, and with a docked robot on its dock, instead of correcting both a second later.
- Opening the popup again shows the last path at once, while it checks for a newer one.

## v0.1.10

- The popup fills the width of a phone. It used to stop at 90%, with a gap on the right.

## v0.1.9

- A room gets its tick only once the robot's path has covered it. Before, a room it drove through slowly on the way to another could be ticked too.

## v0.1.8

- The robot and dock on the floorplan are smaller and drawn in lines, without the dark outline.
- Docks face the way Roborock's own map shows them, and stand with their back against the wall or unit behind them. The card remembers the place for when the robot is out.
- A washing station seen from above shows its two lids side by side.

## v0.1.7

- New icons. When home, the robot stands on its own kind of dock: a washing station, a bin-emptying dock or a plain charging plate. When out, it's seen from above, with its laser turning while it cleans.
- A green glow when docked. It pulses while charging and stays steady once full.
- The floorplan shows the robot and dock from above, with the dock against the nearest wall, and the empty dock while the robot is out.

## v0.1.6

- The plan shows where the robot is parked when it is docked, as a grey dot.

## v0.1.5

- Mop route (Fast, Standard, Deep, Deep+) and water level in the popup, while the mop is fitted and the job isn't vacuum only. Each shows only what your robot offers.
- The popup's Clean button is green, so it no longer looks like a selected option.

## v0.1.4

- Floor the robot thinks it saw behind a solid wall no longer throws the path off. If a wall cuts a piece off its room and the robot has never driven there, it is left out of the line-up.

## v0.1.3

- Where a floor's rooms lie in one line, each doorway is now lined up by itself, so a plan with one room drawn longer than the robot measures it no longer pushes the path through the walls.

## v0.1.2

- The popup's floorplan shows the units, furniture and stairs from your plan file, so the gaps in the path make sense.
- The path also lines up against the fronts of units and furniture, which the robot sees as walls.

## v0.1.1

- The path is lined up using the walls the robot saw, the rooms and the path itself, not only room positions.
- Clean and the room buttons need a second tap within 5 seconds. Without it, nothing is sent.
- Pause and Dock appear as soon as a clean is sent, and Dock takes one tap.
- The popup lists every room, in step with the plan.
- Icons on most buttons, and arrows on the rows that open.

## v0.1.0

- First version: a slim card with quick actions, and a popup with your floorplan, cleaning choices, parts, dock and settings.
