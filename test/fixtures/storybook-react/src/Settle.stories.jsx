import React, { useEffect, useState } from "react";

import { Card } from "./Card";

// Stories for how a capture settles and plans; the browser test captures
// them on their own.
export default { title: "Settle/Card", component: Card };

function Delayed() {
  const [ready, setReady] = useState(false);
  useEffect(() => {
    const timer = setTimeout(() => setReady(true), 300);
    return () => clearTimeout(timer);
  }, []);
  return ready ? (
    <Card title="Loaded">
      <p>Settled content.</p>
    </Card>
  ) : (
    <p className="fx-skeleton">Loading…</p>
  );
}

// A loading state that a real timer replaces 300 ms after the render: the
// capture keeps its final state, never the skeleton.
export const Timer = { render: () => <Delayed /> };

// Declares a phone viewport: captured once, at 390, and never first at the
// default only to learn it.
export const Phone = {
  args: { title: "Phone", children: <p>Declared phone viewport.</p> },
  parameters: { viewport: { defaultViewport: "iphone12" } },
};

function Remote() {
  const [state, setState] = useState("asking");
  useEffect(() => {
    // Another host, and another port on this machine when the browser test
    // names one in other-port.txt beside the build. `no-cors`: reaching
    // either one resolves.
    const ask = (url) =>
      fetch(url, { mode: "no-cors" }).then(
        () => "reached",
        () => "refused",
      );
    fetch("other-port.txt")
      .then(
        (response) => (response.ok ? response.text() : ""),
        () => "",
      )
      .then((port) =>
        Promise.all([
          ask("http://example.com/design-kit-fixture"),
          ...(/^\d+$/.test(port.trim())
            ? [ask(`http://127.0.0.1:${port.trim()}/design-kit-fixture`)]
            : []),
        ]),
      )
      .then((answers) => setState(answers.join(" ")));
  }, []);
  return (
    <Card title="Remote">
      <p className="fx-remote">{state}</p>
    </Card>
  );
}

// Asks another host and another local port: in a capture both are refused.
export const OtherHost = { render: () => <Remote /> };

function Restyle() {
  const [done, setDone] = useState(false);
  useEffect(() => {
    // An inline <style> in the head (Storybook's own), changed through a
    // CSSOM property setter: the capture reads that sheet again instead of
    // reusing what earlier captures read from it.
    for (const sheet of document.styleSheets) {
      if (sheet.ownerNode?.localName !== "style") continue;
      for (const rule of sheet.cssRules) {
        if (rule.selectorText === ".sb-show-main.sb-main-padded")
          rule.style.borderColor = "rgb(1, 2, 3)";
      }
    }
    setDone(true);
  }, []);
  return (
    <Card title="Restyled">
      <p>{done ? "Border restyled." : "Restyling…"}</p>
    </Card>
  );
}

// Restyles a rule of a shared inline sheet at run time.
export const Restyled = { render: () => <Restyle /> };
