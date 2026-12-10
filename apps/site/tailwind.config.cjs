/** @type {import('tailwindcss').Config} */
module.exports = {
    content: ["./index.html", "./src/**/*.{ts,tsx}"],
    plugins: [
        require("@tailwindcss/forms"),
        require("@tailwindcss/container-queries"),
    ],
    darkMode: "class",
    theme: {
        extend: {
            colors: {
                primary: "#D5FF8E",
                "on-primary": "#233600",
                "primary-container": "#B6E36B",
                "on-primary-container": "#1E2E00",
                secondary: "#CFBDFF",
                "on-secondary": "#381C77",
                "secondary-container": "#513892",
                "on-secondary-container": "#E9DDFF",
                tertiary: "#E5B6F1",
                "on-tertiary": "#452251",
                error: "#FFB4AB",
                "on-error": "#690005",
                "error-container": "#93000A",
                "on-error-container": "#FFDAD6",
                success: "#A9D55F",
                "on-success": "#121F00",
                warning: "#F2C97D",
                "on-warning": "#332200",
                background: "#121412",
                "on-background": "#E2E3DF",
                surface: "#121412",
                "surface-dim": "#0D0F0D",
                "surface-bright": "#383A37",
                "surface-container-lowest": "#0D0F0D",
                "surface-container-low": "#1A1C1A",
                "surface-container": "#1E201E",
                "surface-container-high": "#292A28",
                "surface-container-highest": "#333533",
                "on-surface": "#E2E3DF",
                "surface-variant": "#444939",
                "on-surface-variant": "#C4C9B4",
                outline: "#8E9380",
                "outline-variant": "#444939",
                "inverse-surface": "#E2E3DF",
                "inverse-on-surface": "#2F312E",
            },
            borderRadius: {
                sm: "6px",
                DEFAULT: "10px",
                md: "12px",
                lg: "16px",
                xl: "24px",
                full: "9999px",
            },
            spacing: {
                "gutter-xs": "4px",
                "gutter-sm": "8px",
                "gutter-md": "16px",
                "gutter-lg": "24px",
                "gutter-xl": "32px",
                section: "64px",
                "section-lg": "96px",
                "page-margin": "24px",
            },
            fontFamily: {
                display: ['"Mulish"', "sans-serif"],
                headline: ['"Mulish"', "sans-serif"],
                title: ['"Mulish"', "sans-serif"],
                body: ['"Ubuntu"', "sans-serif"],
                label: ['"Source Code Pro"', "sans-serif"],
                mono: ['"Source Code Pro"', "monospace"],
            },
            fontSize: {
                "display-lg": [
                    "56px",
                    {
                        lineHeight: "62px",
                        letterSpacing: "-1.5px",
                        fontWeight: "800",
                    },
                ],
                "display-lg-mobile": [
                    "32px",
                    {
                        lineHeight: "38px",
                        letterSpacing: "-0.75px",
                        fontWeight: "800",
                    },
                ],
                "display-md": [
                    "44px",
                    {
                        lineHeight: "50px",
                        letterSpacing: "-1px",
                        fontWeight: "800",
                    },
                ],
                "display-md-mobile": [
                    "28px",
                    {
                        lineHeight: "34px",
                        letterSpacing: "-0.5px",
                        fontWeight: "800",
                    },
                ],
                "headline-lg": [
                    "32px",
                    {
                        lineHeight: "38px",
                        letterSpacing: "-0.5px",
                        fontWeight: "700",
                    },
                ],
                "headline-md": [
                    "24px",
                    {
                        lineHeight: "30px",
                        letterSpacing: "-0.25px",
                        fontWeight: "700",
                    },
                ],
                "title-lg": [
                    "20px",
                    {
                        lineHeight: "26px",
                        letterSpacing: "0px",
                        fontWeight: "700",
                    },
                ],
                "title-md": [
                    "16px",
                    {
                        lineHeight: "22px",
                        letterSpacing: "0px",
                        fontWeight: "600",
                    },
                ],
                "body-lg": [
                    "17px",
                    {
                        lineHeight: "26px",
                        letterSpacing: "0px",
                        fontWeight: "400",
                    },
                ],
                "body-md": [
                    "15px",
                    {
                        lineHeight: "22px",
                        letterSpacing: "0px",
                        fontWeight: "400",
                    },
                ],
                "body-sm": [
                    "13px",
                    {
                        lineHeight: "19px",
                        letterSpacing: "0.1px",
                        fontWeight: "400",
                    },
                ],
                "label-lg": [
                    "14px",
                    {
                        lineHeight: "20px",
                        letterSpacing: "0.1px",
                        fontWeight: "500",
                    },
                ],
                "label-sm": [
                    "12px",
                    {
                        lineHeight: "16px",
                        letterSpacing: "0.6px",
                        fontWeight: "500",
                    },
                ],
                "mono-md": [
                    "14px",
                    {
                        lineHeight: "20px",
                        letterSpacing: "0px",
                        fontWeight: "500",
                    },
                ],
            },
            transitionDuration: {
                "state-change": "120ms",
                "surface-enter": "220ms",
                "surface-exit": "150ms",
            },
            transitionDelay: {
                "state-change": "0ms",
                "surface-enter": "0ms",
                "surface-exit": "0ms",
            },
            transitionTimingFunction: {
                "state-change": "ease-out",
                "surface-enter": "cubic-bezier(0.2, 0, 0, 1)",
                "surface-exit": "cubic-bezier(0.3, 0, 1, 1)",
            },
        },
    },
};
