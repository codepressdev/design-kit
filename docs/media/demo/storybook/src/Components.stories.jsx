import React from "react";
import { Badge, Button, Card, ItineraryDay, StatTiles } from "./components.jsx";
import { days, stats } from "./data.js";

export default { title: "Components", parameters: { layout: "padded" } };

export const Stats = { render: () => <StatTiles stats={stats} /> };

export const Itinerary = {
  render: () => (
    <Card title="Itinerary" note="5 days · 11 plans">
      {days.map((day) => (
        <ItineraryDay key={day.day} {...day} />
      ))}
    </Card>
  ),
};

export const Day = { render: () => <ItineraryDay {...days[0]} /> };

export const Buttons = {
  render: () => (
    <div style={{ display: "flex", gap: 10 }}>
      <Button>Share</Button>
      <Button primary>Book the stay</Button>
    </div>
  ),
};

export const Badges = {
  render: () => (
    <div style={{ display: "flex", gap: 8 }}>
      <Badge tone="sea">Booked</Badge>
      <Badge tone="sun">3 to confirm</Badge>
      <Badge tone="coral">Voting</Badge>
    </div>
  ),
};
