# `@credify/react-certificate`

Official **MIT-licensed** code-first JSX certificate & badge template primitives for [Credify](https://github.com/KobiBuilds/credify).

Author deterministic, version-controlled visual designs in React JSX and compile them directly to Credify's zero-Chromium Satori/Resvg/PDF design schema (`@credify/cli design preview` & `design push`).

- Zero runtime dependencies, `< 15 KB` gzipped, React `18` & `19` compatible
- Built-in presets (`A4_LANDSCAPE`, `A4_PORTRAIT`, `LETTER_LANDSCAPE`, `LETTER_PORTRAIT`, `BADGE_SQUARE`, `CUSTOM`)
- Components: `<Certificate>`, `<Badge>`, `<TextField>`, `<AutoShrinkText>`, `<ImageLayer>`, `<OrgLogoSlot>`, `<QrCodeSlot>`
- Automatic dot-notation binding normalization (`recipient.name` → `{{recipient_name}}`)

## Installation

```bash
npm install @credify/react-certificate
# or
pnpm add @credify/react-certificate
```

## Quick Start

```tsx
import {
  AutoShrinkText,
  Certificate,
  OrgLogoSlot,
  QrCodeSlot,
  TextField,
  compileDesignTemplate,
} from "@credify/react-certificate";

export default function DiplomaDesign() {
  return (
    <Certificate
      name="Engineering Diploma"
      preset="A4_LANDSCAPE"
      starterKey="cert_classic_academic"
      tintMode="ORG_BRAND"
    >
      <OrgLogoSlot id="org-logo" x={742} y={72} width={200} height={96} />
      <TextField
        id="heading"
        text="Certificate of Achievement"
        x={140}
        y={190}
        width={1404}
        height={60}
        fontSize={28}
      />
      <AutoShrinkText
        id="recipient"
        binding="recipient.name"
        x={140}
        y={420}
        width={1404}
        height={120}
        minFontSize={24}
        maxFontSize={64}
      />
      <QrCodeSlot id="qr" x={1460} y={960} size={140} />
    </Certificate>
  );
}

// Compile to Credify's Design API payload:
const payload = compileDesignTemplate(<DiplomaDesign />);
```

Push or preview directly with [`@credify/cli`](https://github.com/KobiBuilds/credify/tree/main/sdks/cli#readme):

```bash
credify design preview ./DiplomaDesign.tsx
credify design push ./DiplomaDesign.tsx
```

## License

[MIT](https://github.com/KobiBuilds/credify/blob/main/sdks/react-certificate/LICENSE)
