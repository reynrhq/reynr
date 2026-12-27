cask "reynr" do
  arch arm: "aarch64", intel: "x64"

  version "0.10.3"
  sha256 arm:   "63a25db29754fb583de4fcf3508b0253c71a48ef19913ffdb013162a76e223c3",
         intel: "9f02a2e0129ee28f97e72b1903b1a0c2a2a9572182dee72886c89cefa346e28a"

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
