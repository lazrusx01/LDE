import type { ColorValue } from "react-native";
import Svg, { Path } from "react-native-svg";
import { withUniwind } from "uniwind";

const ThemedPath = withUniwind(Path);

export function T3Wordmark(props: {
  readonly height: number;
  readonly color?: ColorValue;
  readonly colorClassName?: string;
}) {
  const aspectRatio = 636 / 516;
  return (
    <Svg
      accessibilityLabel="LDE"
      height={props.height}
      width={props.height * aspectRatio}
      viewBox="180 214 636 516"
    >
      <ThemedPath
        d="M 326 420 L 248 492 L 288 556 H 244 L 204 492 L 282 420 Z"
        color={props.color}
        colorClassName={props.colorClassName}
        fill="currentColor"
        opacity={0.45}
      />
      <ThemedPath
        d="M 363 303 H 650 L 553 430 L 460 472 L 541 363 H 329 Z"
        color={props.color}
        colorClassName={props.colorClassName}
        fill="currentColor"
      />
      <Path d="M 460 472 L 553 430 L 348 706 H 279 Z" fill="#D4FB4A" />
      <Path d="M 729 238 H 786 L 541 502 Z" fill="#D4FB4A" />
      <ThemedPath
        d="M 448 617 H 713 L 677 677 H 403 Z"
        color={props.color}
        colorClassName={props.colorClassName}
        fill="currentColor"
      />
      <Path
        d="M 730 420 L 792 492 L 732 560 H 688 L 748 492 L 686 420 Z"
        fill="#D4FB4A"
        opacity={0.85}
      />
    </Svg>
  );
}
