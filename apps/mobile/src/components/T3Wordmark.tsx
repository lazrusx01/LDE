import type { ColorValue } from "react-native";
import Svg, { Path } from "react-native-svg";
import { withUniwind } from "uniwind";

const ThemedPath = withUniwind(Path);

export function T3Wordmark(props: {
  readonly height: number;
  readonly color?: ColorValue;
  readonly colorClassName?: string;
}) {
  const aspectRatio = 108 / 40;
  return (
    <Svg
      accessibilityLabel="LDE"
      height={props.height}
      width={props.height * aspectRatio}
      viewBox="0 0 108 40"
    >
      <ThemedPath
        fillRule="evenodd"
        clipRule="evenodd"
        d="M4 4H13V29H29V36H4V4ZM36 4H53C63 4 68 10.5 68 20C68 29.5 63 36 53 36H36V4ZM45 11.5V28.5H52.5C57 28.5 59.5 25.5 59.5 20C59.5 14.5 57 11.5 52.5 11.5H45ZM76 4H104V11.5H85V16.5H101V23.5H85V28.5H104V36H76V4Z"
        color={props.color}
        colorClassName={props.colorClassName}
        fill="currentColor"
      />
    </Svg>
  );
}
