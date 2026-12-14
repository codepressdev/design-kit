# react-native-web 0.21.3 (test fixture)

The design kit's React Native tests render components through
react-native-web without making it a workspace dependency: a workspace copy
would also satisfy Expo's optional `react-native-web` peer in `apps/mobile`
and change that app's resolved dependency graph. The tests seed the kit's
cache folder (`DESIGN_KIT_CACHE_DIR`) with this folder, which is where
`capture components` installs react-native-web for a project that has none.

`dist/index.mjs` is react-native-web 0.21.3 and its dependencies bundled into one
minified ESM file, with `react`, `react-dom` and their subpaths left as
imports. `LICENSE` is react-native-web's MIT license. To rebuild it, outside
the workspace:

```sh
mkdir rnw && cd rnw && npm init -y
npm install react-native-web@0.21.3 react@19 react-dom@19
npx esbuild node_modules/react-native-web/dist/index.js --bundle \
  --format=esm --platform=browser --target=es2020 --minify \
  --legal-comments=none --define:process.env.NODE_ENV='"production"' \
  --external:react --external:'react/*' --external:react-dom \
  --external:'react-dom/*' --outfile=dist/index.mjs
```
