export function T3AppIcon(props: { readonly className?: string }) {
  return (
    <svg
      viewBox="0 0 40 40"
      xmlns="http://www.w3.org/2000/svg"
      aria-hidden="true"
      className={props.className}
    >
      <rect width="40" height="40" rx="9" fill="currentColor" />
      <path
        fillRule="evenodd"
        clipRule="evenodd"
        d="M6.5 13H9.2V24.2H14V27H6.5V13ZM16.2 13H21.4C24.5 13 26.2 15.2 26.2 20C26.2 24.8 24.5 27 21.4 27H16.2V13ZM18.9 15.7V24.3H21.2C22.7 24.3 23.5 23 23.5 20C23.5 17 22.7 15.7 21.2 15.7H18.9ZM28.2 13H35.8V15.7H30.9V18.4H35V21H30.9V24.3H35.8V27H28.2V13Z"
        fill="var(--background)"
      />
    </svg>
  );
}
