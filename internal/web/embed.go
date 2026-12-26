package web

import _ "embed"

//go:embed index.html
var IndexHTML []byte

//go:embed favicon.svg
var FaviconSVG []byte

//go:embed favicon.ico
var FaviconICO []byte

//go:embed apple-touch-icon.png
var AppleTouchIconPNG []byte
