# Profiles and parametric CAD
> [!CAUTION]
> Printer configuration can move hardware or energise heaters. Review pins,
> thermistors, motion limits, included files, and rendered variables for the
> exact printer target before applying configuration. Klippee creates backups
> and asks before overwrites, but it does not make an unreviewed configuration
> safe.

## Create filament and slicer profiles

Open **Orca Workspace → Open preset editor** to manage individual saved presets.
Import a preset or bundle, or choose **New printer**, **New process** or **New
filament**. Enter a name, edit the applicable settings, and choose **Save preset**.
Signed-in saves are stored in your account's cloud preset library.

To remove one, select it, choose **Delete**, read the confirmation and choose
**Delete preset**. This removes the hosted preset and this browser's cached copy.
Presets attached to private configuration packages are protected; remove those
attachments or delete an unused package first. A changed preset requires a reload
before deletion. Pending imports, saves and publications must finish first.

Published copies and their public configuration links remain available. Deleting
a preset does not unpublish it, change printer files, remove saved configuration
history, or remove independent imported backups and saved setups. Local state is
kept if cloud deletion fails. Legacy or unrecognised formats appear under
**Other saved assets**, where they can also be inspected and deleted.

Publishing makes the profile public. Review notes, G-code, machine identifiers,
and any other content before sharing.


## Generate parametric CAD components

Open **Gridfinity Editor**, **OpenGrid Editor**, or **OpenGrid Underware
Editor** under **CAD** in the sidebar.

1. Select the type of component from the library on the left.
2. Adjust the component parameters on the right.
3. Inspect the 3D preview. It loads automatically and updates after a short pause in editing.
4. Export the generated STL when satisfied.

The browser generates the geometry and saves parameter settings for each
component. OpenGrid opens **Lite Tile**. Underware opens **Straight Channel**
with the Monokini design selected. For components that have both versions, use
**Design** to choose between Underware 2.0 and Monokini.
[CAD libraries and model sources](../reference/third-party.md#browser-cad).

## Design labelled Gridfinity bins and trays

Gridfinity Editor opens **Bins** by default. The component list also offers
**Lite Bins**, **Baseplates**, and **Labelled Bins**.

Bins, Lite Bins, and new Labelled Bin designs default to **0.8 mm** for walls
and dividers. All three bin types offer **Full**, **Lite**, and **None** for the
stacking lip. Previously saved Labelled Bins use their original thickness
until you edit **Wall thickness**.

Open **Gridfinity Editor → Labelled Bins**. Use one compartment for a
standalone bin, or add compartments and rows for a tray that prints as one
piece. **New design** gives each printable bin or tray its own name, dimensions
and labels. Designs are saved in the current browser.

Use **New design from preset** to start from one of the socket-head screw bins
or heat-set insert trays for M2, M2.5, M3, M4, M5, M6, or M8. Each selection
creates an editable copy with the reference labels, layout, and starting
height. Screw rows keep their relative depths as you resize the tray with the
row depths on Auto. Enter a row depth in millimetres to set it explicitly.

- **X** (width) and **Y** (depth) use whole 42 mm Gridfinity units from 1 to 8.
  **Z** (height) accepts fractional 7 mm units from 2 to 20.
- **Stacking lip** offers **Full**, **Lite**, and **None**. Full and Lite add
  3.8 mm to the finished height of Labelled Bins. Lite uses a thinner rim.
  None gives the bin a flat top.
- Add rows from front to back. Set row depths and compartment widths in
  millimetres, or leave fields blank to divide the available space after
  walls. **Length** sets an individual compartment's front-to-back size within
  its row. Shorter compartments leave solid material behind them. **Storage
  depth** measures from the floor to the top of the bin body and lets you raise the
  floor for shallower parts.
- Enter a single-line label of up to 80 characters for each tab, or leave it
  blank. The generator scales text to fit and reports characters that its
  label font cannot draw.
- **3D** previews the scoops, stacking lip, and engraved tabs automatically.
  Switch to **Plan** to inspect the compartment layout as you edit.
- **Export STL** downloads the engraved bin. **Export with label inlay**
  downloads a ZIP with `bin.stl` and `labels.stl`. Extract both, import them
  into the slicer together as one object with two parts, and assign the label
  part a second filament. Both parts share the same print coordinates.

Klippee generates Labelled Bins with build123d. The feet and Full stacking lip
use reference profiles from the Fusion Gridfinity add-in.
[Gridfinity Generator by Lev Mishin](https://github.com/Le0Michine/FusionGridfinityGenerator).
