cask "reynr" do
  arch arm: "aarch64", intel: "x64"

  version "0.10.6"
  sha256 arm:   "a4b31bba271cf0a225543bfff54e174501c10e1f2ffda7f81c265811cadac6c3",
         intel: "f49abf69fdfa1009edf17c7fdac63adef057405b18aef19d388af89c4f01eae1"

  url "https://github.com/reynrhq/reynr/releases/download/v#{version}/Reynr_#{version}_#{arch}.dmg"
  name "Reynr"
  desc "Lightweight local workspace for running AI coding CLIs side by side without an IDE"
  homepage "https://github.com/reynrhq/reynr"

  livecheck do
    url :url
    strategy :github_latest
  end

  app "Reynr.app"

  zap trash: [
    "~/.reynr",
    "~/Library/Application Support/dev.aiden.reynr",
    "~/Library/Caches/dev.aiden.reynr",
    "~/Library/Preferences/dev.aiden.reynr.plist",
  ]
end
