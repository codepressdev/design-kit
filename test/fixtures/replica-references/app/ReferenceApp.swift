// The reference app for the design kit's built-in replicas: it draws one
// UIKit view that a React Native library wraps (the navigation bar
// react-native-screens draws, UIVisualEffectView for BlurView,
// UISegmentedControl, UISlider, UIPickerView, UIDatePicker, UISwitch,
// UIActivityIndicatorView, MKMapView, AVPlayerViewController) at a fixed
// place on screen, so a simulator screenshot cropped to that place is the
// reference `design-kit replica check` compares the replica with.
//
// Launch arguments: -case <JSON of one entry of ../cases.json> -theme light|dark
// scripts/replica-references.mjs builds it, runs every case and crops.
import AVKit
import MapKit
import UIKit

/** Where the case's canvas sits on screen, in points; the script crops here. */
let canvasTop: CGFloat = 200

struct Case {
  let raw: [String: Any]
  var native: [String: Any] { raw["native"] as? [String: Any] ?? [:] }
  var kind: String { native["kind"] as? String ?? "" }
  var width: CGFloat { CGFloat((raw["size"] as? [Double])?[0] ?? 402) }
  var height: CGFloat { CGFloat((raw["size"] as? [Double])?[1] ?? 64) }
  func string(_ key: String) -> String? { native[key] as? String }
  func number(_ key: String) -> Double? { (native[key] as? NSNumber)?.doubleValue }
  func bool(_ key: String) -> Bool { (native[key] as? Bool) ?? false }
  func strings(_ key: String) -> [String] { native[key] as? [String] ?? [] }
}

func argument(_ name: String) -> String? {
  let args = ProcessInfo.processInfo.arguments
  guard let at = args.firstIndex(of: name), at + 1 < args.count else { return nil }
  return args[at + 1]
}

func fixedDate(_ iso: String?) -> Date {
  let f = ISO8601DateFormatter()
  return f.date(from: iso ?? "2026-03-14T09:41:00Z") ?? Date(timeIntervalSince1970: 0)
}

final class PickerSource: NSObject, UIPickerViewDataSource, UIPickerViewDelegate {
  let items: [String]
  init(items: [String]) { self.items = items }
  func numberOfComponents(in pickerView: UIPickerView) -> Int { 1 }
  func pickerView(_ pickerView: UIPickerView, numberOfRowsInComponent component: Int) -> Int {
    items.count
  }
  func pickerView(_ pickerView: UIPickerView, titleForRow row: Int, forComponent component: Int)
    -> String?
  { items[row] }
}

final class CanvasController: UIViewController {
  let spec: Case
  var keep: [AnyObject] = []
  var animator: UIViewPropertyAnimator?

  init(spec: Case) {
    self.spec = spec
    super.init(nibName: nil, bundle: nil)
  }
  required init?(coder: NSCoder) { fatalError() }

  override func viewDidLoad() {
    super.viewDidLoad()
    view.backgroundColor = .systemBackground
    let canvas = UIView(
      frame: CGRect(
        x: (view.bounds.width - spec.width) / 2, y: canvasTop, width: spec.width,
        height: spec.height))
    canvas.backgroundColor = .systemBackground
    canvas.clipsToBounds = true
    view.addSubview(canvas)
    build(in: canvas)
  }

  /** `child` centered in `canvas`, at its own size or the one given. */
  func center(_ child: UIView, in canvas: UIView, width: CGFloat? = nil, height: CGFloat? = nil) {
    child.translatesAutoresizingMaskIntoConstraints = false
    canvas.addSubview(child)
    var constraints = [
      child.centerXAnchor.constraint(equalTo: canvas.centerXAnchor),
      child.centerYAnchor.constraint(equalTo: canvas.centerYAnchor),
    ]
    if let width { constraints.append(child.widthAnchor.constraint(equalToConstant: width)) }
    if let height { constraints.append(child.heightAnchor.constraint(equalToConstant: height)) }
    NSLayoutConstraint.activate(constraints)
  }

  func fill(_ child: UIView, in canvas: UIView) {
    child.frame = canvas.bounds
    child.autoresizingMask = [.flexibleWidth, .flexibleHeight]
    canvas.addSubview(child)
  }

  func optional(_ key: String) -> CGFloat? { spec.number(key).map { CGFloat($0) } }

  func build(in canvas: UIView) {
    switch spec.kind {
    case "navbar": navbar(in: canvas)
    case "blur": blur(in: canvas)
    case "segmented":
      let control = UISegmentedControl(items: spec.strings("values"))
      control.selectedSegmentIndex = Int(spec.number("selectedIndex") ?? 0)
      center(control, in: canvas, width: optional("width"), height: optional("height"))
    case "slider":
      let slider = UISlider()
      slider.minimumValue = Float(spec.number("min") ?? 0)
      slider.maximumValue = Float(spec.number("max") ?? 1)
      slider.value = Float(spec.number("value") ?? 0)
      center(slider, in: canvas, width: optional("width"))
    case "picker":
      let picker = UIPickerView()
      let source = PickerSource(items: spec.strings("items"))
      keep.append(source)
      picker.dataSource = source
      picker.delegate = source
      center(picker, in: canvas, width: optional("width"), height: optional("height"))
      picker.selectRow(Int(spec.number("selectedIndex") ?? 0), inComponent: 0, animated: false)
    case "datepicker": datePicker(in: canvas)
    case "switch":
      let control = UISwitch()
      control.isOn = spec.bool("on")
      center(control, in: canvas)
    case "spinner":
      let spinner = UIActivityIndicatorView(style: spec.bool("large") ? .large : .medium)
      spinner.hidesWhenStopped = false
      center(spinner, in: canvas)
    case "map": map(in: canvas)
    case "video": video(in: canvas)
    default:
      let label = UILabel()
      label.text = "unknown kind \(spec.kind)"
      center(label, in: canvas)
    }
  }

  func navbar(in canvas: UIView) {
    let root = UIViewController()
    root.view.backgroundColor = .systemBackground
    root.title = spec.string("backTitle") ?? "Back"
    let nav = UINavigationController(rootViewController: root)
    nav.navigationBar.prefersLargeTitles = spec.bool("largeTitle")
    var top = root
    if spec.string("backTitle") != nil {
      let screen = UIViewController()
      screen.view.backgroundColor = .systemBackground
      nav.pushViewController(screen, animated: false)
      top = screen
    }
    top.title = spec.string("title")
    top.navigationItem.largeTitleDisplayMode = spec.bool("largeTitle") ? .always : .never
    if let right = spec.string("rightTitle") {
      top.navigationItem.rightBarButtonItem = UIBarButtonItem(
        title: right, style: .plain, target: nil, action: nil)
    }
    addChild(nav)
    fill(nav.view, in: canvas)
    nav.didMove(toParent: self)
    keep.append(nav)
  }

  /** A UIVisualEffectView over the backdrop, its strength set the way expo-blur sets intensity. */
  func blur(in canvas: UIView) {
    if let path = Bundle.main.path(forResource: "backdrop", ofType: "png"),
      let image = UIImage(contentsOfFile: path)
    {
      let backdrop = UIImageView(image: image)
      backdrop.contentMode = .scaleToFill
      fill(backdrop, in: canvas)
    }
    let styles: [String: UIBlurEffect.Style] = [
      "regular": .regular, "light": .light, "dark": .dark, "extraLight": .extraLight,
      "prominent": .prominent, "systemMaterial": .systemMaterial,
      "systemThinMaterial": .systemThinMaterial, "systemUltraThinMaterial": .systemUltraThinMaterial,
      "systemThickMaterial": .systemThickMaterial, "systemChromeMaterial": .systemChromeMaterial,
    ]
    let style = styles[spec.string("style") ?? "regular"] ?? .regular
    let effect = UIVisualEffectView(effect: nil)
    let inset = optional("inset") ?? 0
    effect.frame = canvas.bounds.insetBy(dx: inset, dy: inset)
    canvas.addSubview(effect)
    if let intensity = spec.number("intensity") {
      let animator = UIViewPropertyAnimator(duration: 1, curve: .linear) {
        effect.effect = UIBlurEffect(style: style)
      }
      animator.fractionComplete = CGFloat(intensity)
      animator.pausesOnCompletion = true
      self.animator = animator
    } else {
      effect.effect = UIBlurEffect(style: style)
    }
    if let text = spec.string("text") {
      let label = UILabel()
      label.text = text
      label.font = .systemFont(ofSize: 17, weight: .semibold)
      label.textColor = .label
      center(label, in: effect.contentView)
    }
  }

  func datePicker(in canvas: UIView) {
    let picker = UIDatePicker()
    picker.timeZone = TimeZone(identifier: "UTC")
    picker.locale = Locale(identifier: "en_US")
    var calendar = Calendar(identifier: .gregorian)
    calendar.timeZone = TimeZone(identifier: "UTC")!
    picker.calendar = calendar
    switch spec.string("mode") ?? "date" {
    case "time": picker.datePickerMode = .time
    case "datetime": picker.datePickerMode = .dateAndTime
    default: picker.datePickerMode = .date
    }
    switch spec.string("style") ?? "inline" {
    case "compact": picker.preferredDatePickerStyle = .compact
    case "wheels": picker.preferredDatePickerStyle = .wheels
    default: picker.preferredDatePickerStyle = .inline
    }
    picker.date = fixedDate(spec.string("date"))
    center(picker, in: canvas, width: optional("width"), height: optional("height"))
  }

  func map(in canvas: UIView) {
    let map = MKMapView()
    map.pointOfInterestFilter = .excludingAll
    map.showsCompass = false
    map.showsScale = false
    if spec.bool("muted") { map.preferredConfiguration = MKStandardMapConfiguration(emphasisStyle: .muted) }
    let center = CLLocationCoordinate2D(
      latitude: spec.number("latitude") ?? 37.8, longitude: spec.number("longitude") ?? -122.4)
    map.region = MKCoordinateRegion(
      center: center,
      span: MKCoordinateSpan(
        latitudeDelta: spec.number("latitudeDelta") ?? 0.05,
        longitudeDelta: spec.number("longitudeDelta") ?? 0.05))
    for raw in spec.native["markers"] as? [[String: Any]] ?? [] {
      let pin = MKPointAnnotation()
      pin.coordinate = CLLocationCoordinate2D(
        latitude: (raw["latitude"] as? NSNumber)?.doubleValue ?? 0,
        longitude: (raw["longitude"] as? NSNumber)?.doubleValue ?? 0)
      pin.title = raw["title"] as? String
      map.addAnnotation(pin)
    }
    fill(map, in: canvas)
  }

  func video(in canvas: UIView) {
    let controller = AVPlayerViewController()
    if let path = Bundle.main.path(forResource: "frame", ofType: "mp4") {
      let player = AVPlayer(url: URL(fileURLWithPath: path))
      controller.player = player
      // Played to its end: the controls show and stay.
      player.play()
    }
    controller.showsPlaybackControls = true
    addChild(controller)
    fill(controller.view, in: canvas)
    controller.didMove(toParent: self)
    keep.append(controller)
  }
}

@main
final class AppDelegate: UIResponder, UIApplicationDelegate {
  func application(
    _ application: UIApplication,
    configurationForConnecting connectingSceneSession: UISceneSession,
    options: UIScene.ConnectionOptions
  ) -> UISceneConfiguration {
    let config = UISceneConfiguration(name: nil, sessionRole: connectingSceneSession.role)
    config.delegateClass = SceneDelegate.self
    return config
  }
}

final class SceneDelegate: UIResponder, UIWindowSceneDelegate {
  var window: UIWindow?

  func scene(
    _ scene: UIScene, willConnectTo session: UISceneSession,
    options connectionOptions: UIScene.ConnectionOptions
  ) {
    guard let scene = scene as? UIWindowScene else { return }
    let json = argument("-case") ?? "{}"
    let raw =
      (try? JSONSerialization.jsonObject(with: Data(json.utf8))) as? [String: Any] ?? [:]
    let window = UIWindow(windowScene: scene)
    window.overrideUserInterfaceStyle = argument("-theme") == "dark" ? .dark : .light
    window.rootViewController = CanvasController(spec: Case(raw: raw))
    window.makeKeyAndVisible()
    self.window = window
  }
}
