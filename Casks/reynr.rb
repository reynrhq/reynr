cask "reynr" do
  arch arm: "aarch64", intel: "x64"

  version "0.10.4"
  sha256 arm:   "f3cb6256f9bdd1b042c1b07020d84d2f77639da5aa52d0927470d668a35fb89c",
         intel: "514e72d5f3c9e378fc3d04898dea147b3cd90a348a4f0a6200ef3bb277bef249"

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
