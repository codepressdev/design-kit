/**
 * A plain React Native project (no Expo, no react-native-web in its
 * dependencies, no node_modules of its own but three fake packages) for the
 * React Native preview tests, and a kit cache folder seeded with the
 * checked-in react-native-web 0.21.3 bundle, where `capture components` looks
 * for react-native-web when the project has none.
 *
 * - `ProfileCard`: View, Text, Pressable and StyleSheet, with a CSF story.
 * - `LocationCard`: `MapView` and `getToken` from `react-native-fake-maps`, a
 *   package with an `ios/` folder and no web entry (stood in).
 * - `BadgeRow`: `react-native-fancy-badge` (Flow and JSX in a `.js` file) and
 *   `cool-jsx-lib` (untranspiled JSX, a name the kit does not know).
 */
import { cpSync, mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

export const RNW_FIXTURE = fileURLToPath(
  new URL("../fixtures/react-native-web-0.21.3", import.meta.url),
);

function write(file, text) {
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, text);
}

/** A kit cache folder holding react-native-web 0.21.3, as an install leaves it. */
export function seedReactNativeWebCache(cacheDir) {
  cpSync(
    RNW_FIXTURE,
    join(cacheDir, "react-native-web-0.21.3/node_modules/react-native-web"),
    { recursive: true },
  );
  return cacheDir;
}

export function writeReactNativeFixture(repo) {
  write(
    join(repo, "package.json"),
    JSON.stringify(
      {
        name: "rn-fixture",
        private: true,
        scripts: { start: "react-native start", ios: "react-native run-ios" },
        dependencies: {
          react: "^19.0.0",
          "react-native": "0.79.0",
          "react-native-fake-maps": "1.0.0",
          "react-native-fancy-badge": "1.0.0",
          "cool-jsx-lib": "1.0.0",
        },
      },
      null,
      2,
    ),
  );

  write(
    join(repo, "src/components/ProfileCard.tsx"),
    `import React from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";

export function ProfileCard({ name = "Ada Lovelace", role = "Engineer" }: { name?: string; role?: string }) {
  return (
    <View style={styles.card} testID="profile-card">
      <View style={styles.avatar} />
      <View style={styles.body}>
        <Text style={styles.name}>{name}</Text>
        <Text style={styles.role}>{role}</Text>
      </View>
      <Pressable style={styles.button} onPress={() => {}}>
        <Text style={styles.buttonText}>Follow</Text>
      </Pressable>
    </View>
  );
}

const styles = StyleSheet.create({
  card: { flexDirection: "row", alignItems: "center", padding: 16, borderRadius: 12, backgroundColor: "rgb(255, 247, 237)" },
  avatar: { width: 48, height: 48, borderRadius: 24, backgroundColor: "rgb(251, 146, 60)" },
  body: { flex: 1, marginLeft: 12 },
  name: { fontSize: 18, fontWeight: "700", color: "rgb(17, 24, 39)" },
  role: { fontSize: 14, color: "rgb(107, 114, 128)" },
  button: { paddingVertical: 8, paddingHorizontal: 14, borderRadius: 8, backgroundColor: "rgb(37, 99, 235)" },
  buttonText: { color: "rgb(255, 255, 255)", fontWeight: "600" },
});
`,
  );
  write(
    join(repo, "src/components/ProfileCard.stories.tsx"),
    `import { ProfileCard } from "./ProfileCard";

const meta = {
  title: "People/ProfileCard",
  component: ProfileCard,
  args: { name: "Ada Lovelace", role: "Engineer" },
};
export default meta;

export const Default = {};
`,
  );

  write(
    join(repo, "src/components/LocationCard.tsx"),
    `import React from "react";
import { StyleSheet, Text, View } from "react-native";
import { MapView, getToken } from "react-native-fake-maps";

export function LocationCard() {
  const token = getToken();
  return (
    <View style={styles.card}>
      <Text style={styles.title}>Pickup point</Text>
      <MapView style={styles.map} zoom={12} showsUserLocation onPress={() => {}} />
      <Text testID="token">{"token:" + String(token)}</Text>
    </View>
  );
}

const styles = StyleSheet.create({
  card: { padding: 12 },
  title: { fontSize: 16, fontWeight: "600" },
  map: { width: 320, height: 180 },
});
`,
  );

  write(
    join(repo, "src/components/BadgeRow.tsx"),
    `import React from "react";
import { View } from "react-native";
import { FancyBadge } from "react-native-fancy-badge";
import { CoolChip } from "cool-jsx-lib";

export function BadgeRow() {
  return (
    <View style={{ flexDirection: "row" }}>
      <FancyBadge label="Flow badge" count={3} />
      <CoolChip text="JSX chip" />
    </View>
  );
}
`,
  );

  // A native package: an ios/ folder and no web entry. Loading its JS would
  // fail the build, so the test also proves it is never bundled.
  const maps = join(repo, "node_modules/react-native-fake-maps");
  write(
    join(maps, "package.json"),
    JSON.stringify({
      name: "react-native-fake-maps",
      version: "1.0.0",
      main: "index.js",
    }),
  );
  write(
    join(maps, "index.js"),
    `import { requireNativeComponent, TurboModuleRegistry } from "react-native";
throw new Error("native module code must not be bundled");
export const MapView = requireNativeComponent("FakeMap");
export function getToken() { return TurboModuleRegistry.getEnforcing("FakeMaps").getToken(); }
`,
  );
  write(join(maps, "ios/FakeMaps.m"), "// native code\n");

  // Flow and JSX in a .js file, under a react-native-* name.
  const badge = join(repo, "node_modules/react-native-fancy-badge");
  write(
    join(badge, "package.json"),
    JSON.stringify({
      name: "react-native-fancy-badge",
      version: "1.0.0",
      main: "index.js",
    }),
  );
  write(
    join(badge, "index.js"),
    `/**
 * @flow strict-local
 */
import * as React from "react";
import type { Node } from "react";
import { Text, View, StyleSheet } from "react-native";

export type BadgeProps = {|
  +label: string,
  count?: ?number,
|};

type Tone = "info" | "warn";

const tone: Tone = "info";

export function FancyBadge({ label, count }: BadgeProps): Node {
  const shown: ?string = count == null ? null : String(count);
  return (
    <View style={styles.badge} data-tone={tone}>
      <Text style={styles.label}>{label}</Text>
      {shown != null ? <Text style={styles.count}>{shown}</Text> : null}
    </View>
  );
}

const styles = StyleSheet.create({
  badge: { flexDirection: "row", padding: 4, backgroundColor: "rgb(220, 252, 231)" },
  label: { color: "rgb(22, 101, 52)" },
  count: { marginLeft: 4, fontWeight: "700" },
});
`,
  );

  // Untranspiled JSX under a name the kit does not know: the first build
  // fails to parse it, and the retry transpiles it.
  const chip = join(repo, "node_modules/cool-jsx-lib");
  write(
    join(chip, "package.json"),
    JSON.stringify({
      name: "cool-jsx-lib",
      version: "1.0.0",
      main: "index.js",
    }),
  );
  write(
    join(chip, "index.js"),
    `import React from "react";
import { Text } from "react-native";

export function CoolChip({ text }) {
  return <Text style={{ marginLeft: 8 }}>{text}</Text>;
}
`,
  );
  return repo;
}

/** A replica of `react-native-fake-maps`' MapView, in the project. */
export function writeMapViewReplica(repo) {
  write(
    join(repo, ".design-kit/replicas/react-native-fake-maps/MapView.web.tsx"),
    `import React from "react";
import { Text, View } from "react-native";

export default function MapView({ style }: { style?: unknown }) {
  return (
    <View style={[{ backgroundColor: "rgb(186, 230, 253)" }, style]} testID="map-replica">
      <Text>Map replica</Text>
    </View>
  );
}
`,
  );
}

/**
 * A package with native code that also ships a web build, shaped like
 * react-native-svg: a CommonJS `main` that must not be bundled, an ESM
 * `module` with a `.web.js` platform file, and a Node built-in import
 * (`buffer`) the browser does not have. `SvgBadge` renders it.
 */
export function writeWebBuildNativePackage(repo) {
  const svg = join(repo, "node_modules/react-native-fake-svg");
  write(
    join(svg, "package.json"),
    JSON.stringify({
      name: "react-native-fake-svg",
      version: "1.0.0",
      main: "lib/commonjs/index.js",
      module: "lib/module/index.js",
    }),
  );
  write(join(svg, "android/build.gradle"), "// native code\n");
  write(
    join(svg, "lib/commonjs/index.js"),
    `require("buffer");\nthrow new Error("the commonjs build must not be bundled");\n`,
  );
  write(
    join(svg, "lib/module/index.js"),
    `import { Buffer } from "buffer";
import { Text } from "react-native";
import { platform } from "./platform";

export function FakeSvg() {
  return <Text testID="fake-svg">{"svg:" + platform + ":" + typeof Buffer}</Text>;
}
`,
  );
  write(
    join(svg, "lib/module/platform.js"),
    `export const platform = "native-file-must-not-be-bundled";\n`,
  );
  write(
    join(svg, "lib/module/platform.web.js"),
    `export const platform = "web";\n`,
  );
  write(
    join(repo, "src/components/SvgBadge.tsx"),
    `import React from "react";
import { FakeSvg } from "react-native-fake-svg";

export function SvgBadge() {
  return <FakeSvg />;
}
`,
  );
}

/**
 * A dependency that does not build (a Flow cast, which the Flow strip leaves
 * in place), and `CastUse`, the one component that imports it.
 */
export function writeBrokenDependency(repo) {
  const cast = join(repo, "node_modules/react-native-flow-cast");
  write(
    join(cast, "package.json"),
    JSON.stringify({
      name: "react-native-flow-cast",
      version: "1.0.0",
      main: "index.js",
    }),
  );
  write(
    join(cast, "index.js"),
    `// @flow\nexport function cast(props: Object): string {\n  return ((props.text: any): string);\n}\n`,
  );
  write(
    join(repo, "src/components/CastUse.tsx"),
    `import React from "react";
import { Text } from "react-native";
import { cast } from "react-native-flow-cast";

export function CastUse() {
  return <Text>{cast({ text: "c" })}</Text>;
}
`,
  );
}

/**
 * `SettingsScreen`: a native-stack header (`@react-navigation/native-stack`,
 * which draws `@react-navigation/elements`' `Header` on the web, as the real
 * one does) over an `expo-blur` `BlurView`. Both packages have web builds of
 * their own (expo-blur with an `ios/` folder and a `.web.js` file), which
 * draw `data-testid="…-web"` markers the kit's replicas replace.
 */
export function writeNativeStackFixture(repo) {
  write(
    join(repo, "src/components/SettingsScreen.tsx"),
    `import React from "react";
import { Text, View } from "react-native";
import { NativeStackHeader } from "@react-navigation/native-stack";
import { BlurView } from "expo-blur";

export function SettingsScreen() {
  return (
    <View style={{ width: 390 }}>
      <NativeStackHeader options={{ title: "Settings" }} back={{ title: "Back" }} />
      <View style={{ height: 120, backgroundColor: "rgb(255, 59, 48)" }}>
        <BlurView tint="regular" intensity={50} style={{ position: "absolute", left: 16, right: 16, top: 16, bottom: 16 }} />
        <Text>Behind the blur</Text>
      </View>
    </View>
  );
}
`,
  );
  const blur = join(repo, "node_modules/expo-blur");
  write(
    join(blur, "package.json"),
    JSON.stringify({
      name: "expo-blur",
      version: "15.0.0",
      main: "build/index.js",
    }),
  );
  write(join(blur, "expo-module.config.json"), "{}\n");
  write(join(blur, "ios/BlurView.swift"), "// native code\n");
  write(
    join(blur, "build/index.js"),
    `export { BlurView } from "./BlurView";\nexport const BlurTint = { light: "light", dark: "dark" };\n`,
  );
  write(
    join(blur, "build/BlurView.js"),
    `throw new Error("the native BlurView must not be bundled");\n`,
  );
  write(
    join(blur, "build/BlurView.web.js"),
    `import React from "react";
import { View } from "react-native";
export function BlurView(props) {
  return React.createElement(View, { style: props.style, testID: "expo-blur-web" });
}
`,
  );

  const elements = join(repo, "node_modules/@react-navigation/elements");
  write(
    join(elements, "package.json"),
    JSON.stringify({
      name: "@react-navigation/elements",
      version: "2.6.0",
      main: "index.js",
    }),
  );
  write(
    join(elements, "index.js"),
    `import React from "react";
import { Text, View } from "react-native";
export function getHeaderTitle(options, fallback) {
  return typeof options.headerTitle === "string" ? options.headerTitle : options.title ?? fallback;
}
export function Header(props) {
  return React.createElement(View, { testID: "elements-web-header" }, React.createElement(Text, null, props.title));
}
`,
  );
  const stack = join(repo, "node_modules/@react-navigation/native-stack");
  write(
    join(stack, "package.json"),
    JSON.stringify({
      name: "@react-navigation/native-stack",
      version: "7.3.0",
      main: "index.js",
    }),
  );
  write(
    join(stack, "index.js"),
    `import React from "react";
import { Header, getHeaderTitle } from "@react-navigation/elements";
export function NativeStackHeader({ options, back }) {
  return React.createElement(Header, { title: getHeaderTitle(options, "Home"), back });
}
`,
  );
  return repo;
}
