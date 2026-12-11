import React from "react";
import {
  AppShell,
  Button,
  Card,
  ItineraryDay,
  StatTiles,
} from "./components.jsx";
import { days, stats } from "./data.js";

export default { title: "Layout/App Shell", component: AppShell };

export const Trip = {
  render: () => (
    <AppShell
      crumb="Trips / Lisbon offsite"
      title="Lisbon offsite"
      sub="May 14 – 18 · 8 travellers · Alfama, Lisbon"
      actions={
        <>
          <Button>Share</Button>
          <Button primary>Book the stay</Button>
        </>
      }
    >
      <StatTiles stats={stats} />
      <Card title="Itinerary" note="5 days · 11 plans">
        {days.map((day) => (
          <ItineraryDay key={day.day} {...day} />
        ))}
      </Card>
    </AppShell>
  ),
};
