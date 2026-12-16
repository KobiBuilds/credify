# `@credify/react-certificate`

Official **MIT-licensed** code-first JSX certificate & badge template primitives for [Credify](https://github.com/KobiBuilds/credify).

Author deterministic, version-controlled templates in React JSX and compile them directly to Credify's zero-Chromium Satori/Resvg/PDF template schema (`@credify/cli template preview` & `template push`).

- Zero runtime dependencies, `< 15 KB` gzipped, React `18` & `19` compatible
- Built-in format presets (`CERTIFICATE_A4_LANDSCAPE`, `CERTIFICATE_LETTER_LANDSCAPE`, `BADGE_SQUARE`, plus `CUSTOM_SVG` / `CUSTOM_PNG`)
- Components: `<Certificate>`, `<TextField>`, `<AutoShrinkText>`, `<ImageLayer>`, `<QrCodeSlot>`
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
  QrCodeSlot,
  TextField,
  compileCertificateTemplate,
} from "@credify/react-certificate";

export default function DiplomaTemplate() {
  return (
    <Certificate
      name="Engineering Diploma"
      format="CERTIFICATE_A4_LANDSCAPE"
      defaultAchievementName="B.S. Computer Science"
      defaultAchievementDescription="Awarded for completing the core curriculum."
    >
      <TextField
        id="heading"
        text="Certificate of Achievement"
        x={140}
        y={100}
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

// Compile to Credify's Template API payload:
const payload = compileCertificateTemplate(<DiplomaTemplate />);
```

Push or preview directly with [`@credify/cli`](https://github.com/KobiBuilds/credify/tree/main/sdks/cli#readme):

```bash
credify template preview ./DiplomaTemplate.tsx
credify template push ./DiplomaTemplate.tsx
```

## License

[MIT](https://github.com/KobiBuilds/credify/blob/main/sdks/react-certificate/LICENSE)
