// The design kit's react-native-web fixture: two phone screens (/ and
// /settings, one bundle), styled only through StyleSheet.create, with testIDs
// (rendered as data-testid) for the capture's ready selector and slots.
import { useEffect, useState } from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";

const ROWS = ["Design review", "Ship the beta", "Reply to Sam"];

// Created after first paint, as a lazily loaded screen does: its class rules
// reach react-native-web's sheet through insertRule, never as style text.
let lateStyles = null;
function syncedStyles() {
  lateStyles ??= StyleSheet.create({
    badge: {
      alignSelf: "flex-start",
      backgroundColor: "rgb(10, 125, 79)",
      borderRadius: 999,
      paddingHorizontal: 10,
      paddingVertical: 4,
    },
    label: { color: "rgb(255, 255, 255)", fontSize: 12, fontWeight: "600" },
  });
  return lateStyles;
}

function Synced() {
  const late = syncedStyles();
  return (
    <View testID="synced" style={late.badge}>
      <Text style={late.label}>Synced</Text>
    </View>
  );
}

// Settings' card is created late too, in an earlier react-native-web group
// (paddingHorizontal) than the module's inset (paddingLeft), which must
// still win: the card's left padding is 4px.
let settingsStyles = null;
function cardStyles() {
  settingsStyles ??= StyleSheet.create({
    card: {
      backgroundColor: "rgb(255, 255, 255)",
      borderRadius: 12,
      paddingHorizontal: 32,
      paddingVertical: 14,
    },
  });
  return settingsStyles;
}

/** True two frames after the first one painted. */
function useAfterPaint() {
  const [done, setDone] = useState(false);
  useEffect(() => {
    let frame = requestAnimationFrame(() => {
      frame = requestAnimationFrame(() => setDone(true));
    });
    return () => cancelAnimationFrame(frame);
  }, []);
  return done;
}

function Settings() {
  const loaded = useAfterPaint();
  return (
    <View testID="settings-screen" style={styles.screen}>
      <View style={styles.header}>
        <Text accessibilityRole="header" style={styles.title}>
          Settings
        </Text>
      </View>
      <View testID="main" style={styles.main}>
        {loaded ? (
          <View
            testID="settings-card"
            style={[cardStyles().card, styles.inset]}
          >
            <Text style={styles.rowText}>Notifications</Text>
          </View>
        ) : null}
      </View>
    </View>
  );
}

export default function App() {
  if (window.location.pathname.startsWith("/settings")) return <Settings />;
  return <Home />;
}

function Home() {
  const synced = useAfterPaint();
  return (
    <View testID="home-screen" style={styles.screen}>
      <View style={styles.header}>
        <Text accessibilityRole="header" style={styles.title}>
          Inbox
        </Text>
        {synced ? <Synced /> : null}
      </View>
      <View testID="main" style={styles.main}>
        {ROWS.map((row) => (
          <View key={row} style={styles.row}>
            <Text style={styles.rowText}>{row}</Text>
          </View>
        ))}
        <Pressable accessibilityRole="button" style={styles.button}>
          <Text style={styles.buttonText}>New task</Text>
        </Pressable>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: "rgb(246, 247, 249)" },
  header: {
    paddingHorizontal: 20,
    paddingTop: 56,
    paddingBottom: 12,
    gap: 8,
  },
  title: { fontSize: 28, fontWeight: "700", color: "rgb(17, 24, 39)" },
  main: { paddingHorizontal: 20, gap: 10 },
  row: {
    backgroundColor: "rgb(255, 255, 255)",
    borderRadius: 12,
    paddingHorizontal: 16,
    paddingVertical: 14,
  },
  rowText: { fontSize: 16, color: "rgb(31, 41, 55)" },
  inset: { paddingLeft: 4 },
  button: {
    marginTop: 8,
    backgroundColor: "rgb(37, 99, 235)",
    borderRadius: 12,
    paddingVertical: 14,
    alignItems: "center",
  },
  buttonText: { color: "rgb(255, 255, 255)", fontSize: 16, fontWeight: "600" },
});
