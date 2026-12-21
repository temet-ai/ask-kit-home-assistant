The caller wants a Home Assistant dashboard looked at the way its owner will see it, on a phone and a desktop, and a verdict.

A look drops every change and lists it. Switch an entity with `ha.call` only when the caller named it, and switch it back after.

1. `await ha.where()`, then `await scripts.run("check", { dashboard })`. A missing entity is a finding before you look at anything.
2. Take the pictures: `await scripts.run("look", { dashboard, steps })`, or `preview` with the file and card files when the dashboard is
   not deployed yet. Start with `shot:open`. Then for each view, tap a card of each kind and shoot what opens. On the phone, scroll to
   the bottom and shoot that too. For a card that zooms or pans, try `pinch:0.5,0.5,2,first` and `pinch:0.5,0.5,0.5,second`.
3. Look at every screenshot with `view(path)`, whole, before you judge. Judge what you saw, and say which findings come from a picture
   and which from the script's report.
4. Check:
   - every card shows (no `errorCards`, no "Entity not found", no "Custom element doesn't exist");
   - on the phone, nothing is cut off or runs off the side, text is readable, and controls are big enough to hit;
   - the phone shows what is used most first. A screen with every control at once was "quite busy with no way to hide items" to one
     owner;
   - a tap opens one sheet, for the thing tapped (`dialog`), and a control sends the service it should (`dropped`, or `note` for a
     `set` step);
   - every icon and label is on the thing it stands for;
   - `complaints` from the browser, and `resourcesLoaded`: a card resource the dashboard does not use still loads, and slows the phone.
5. Report `PASS` or `REVISE`, then one line per finding: what is wrong, the screenshot's path, and where in it. Findings only: no
   praise, and nothing about how the pictures were taken.
