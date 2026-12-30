# frozen_string_literal: true

# ruby _tools/test_apply_changes.rb
require 'minitest/autorun'
require 'tmpdir'
require 'fileutils'
require_relative 'apply_changes'

class ApplyChangesTest < Minitest::Test
  REPO = File.expand_path('..', __dir__)

  def setup
    @root = Dir.mktmpdir
    FileUtils.mkdir_p([File.join(@root, 'assets/img')])
    FileUtils.cp_r(File.join(REPO, '_maps'), @root)
    File.write(File.join(@root, 'assets/img/new-photo.jpg'), 'x')
  end

  def teardown
    FileUtils.rm_rf(@root)
  end

  def path(map) = File.join(@root, '_maps', "#{map}.md")
  def read(map) = File.read(path(map), mode: 'rb', encoding: 'UTF-8').gsub("\r\n", "\n")
  def maps(map) = YAML.safe_load(read(map)[/\A---\n(.*?\n)---/m, 1])['maps']
  def apply(map, *changes) = Submission.new({ 'version' => 1, 'map' => map, 'changes' => changes }, @root).apply

  # [removed lines, added lines]
  def changed_lines(map)
    before = read(map).lines(chomp: true)
    yield
    after = read(map).lines(chomp: true)
    a = before.dup
    b = after.dup
    a.shift && b.shift while a.any? && a.first == b.first
    a.pop && b.pop while a.any? && a.last == b.last
    [a, b]
  end

  def pin(map, region, index)
    marker = maps(map)[region]['markers'][index]
    { 'title' => marker['title'], 'coords' => marker['coords'] }
  end

  def refute_applied(pattern, map, *changes)
    before = read(map)
    error = assert_raises(SubmissionError) { apply(map, *changes) }
    assert_match(pattern, error.message)
    assert_equal before, read(map)
  end

  def add(set) = { 'op' => 'pin-add', 'region' => 'Honolulu', 'set' => { 'title' => 'X', 'coords' => [21.3, -157.8] }.merge(set) }

  def test_every_map_file_survives_a_round_trip_unchanged
    Dir.glob(File.join(REPO, '_maps/*.md')).each do |file|
      text = File.read(file, mode: 'rb', encoding: 'UTF-8')
      assert_equal text, MapFile.new(text).to_s, file
    end
  end

  def test_an_edit_touches_only_its_own_line
    ref = pin('oahu', 'Honolulu', 1)
    removed, added = changed_lines('oahu') { apply('oahu', { 'op' => 'pin-update', 'pin' => ref, 'set' => { 'description' => 'Go early.' } }) }
    assert_equal 1, removed.length
    assert_equal ['        description: Go early.'], added
  end

  def test_moving_a_pin_touches_only_its_coords
    ref = pin('maui', 'West Maui', 0)
    removed, added = changed_lines('maui') { apply('maui', { 'op' => 'pin-update', 'pin' => ref, 'set' => { 'coords' => [20.879, -156.6831234] } }) }
    assert_equal 1, removed.length
    assert_equal ['        coords: [20.879, -156.6831234]'], added
  end

  def test_the_first_key_of_a_pin_keeps_its_dash
    ref = pin('bigisland', 'South Hilo', 0)
    _, added = changed_lines('bigisland') { apply('bigisland', { 'op' => 'pin-update', 'pin' => ref, 'set' => { 'title' => "Ratana's: Thai" } }) }
    assert_equal [%(      - title: "Ratana's: Thai")], added
  end

  def test_adding_a_pin_with_everything
    set = { 'title' => 'Shave ice 🍧', 'coords' => [21.3, -157.8], 'category' => 'Food', 'image' => 'new-photo.jpg',
            'description' => "Cold.\n\n* Li hing\n* Ube", 'links' => ['https://example.com/a?b=c'] }
    removed, added = changed_lines('oahu') { apply('oahu', { 'op' => 'pin-add', 'region' => 'Honolulu', 'set' => set }) }
    assert_empty removed
    assert_equal 11, added.length
    marker = maps('oahu')['Honolulu']['markers'].last
    assert_equal set, marker.merge('description' => marker['description'].strip)
  end

  def test_a_pin_changes_region_and_order
    ref = pin('maui', 'Upcountry', 0)
    first = pin('maui', 'West Maui', 0)
    apply('maui', { 'op' => 'pin-update', 'pin' => ref, 'set' => { 'region' => 'West Maui' } },
          { 'op' => 'order', 'region' => 'West Maui', 'pins' => [ref, first] })
    titles = maps('maui')['West Maui']['markers'].map { |m| m['title'] }
    assert_equal [ref['title'], first['title']], titles.first(2)
    assert_equal 12, titles.length
    assert_equal 9, maps('maui')['Upcountry']['markers'].length
  end

  def test_regions_are_added_renamed_and_deleted
    ring = [[21.0, -157.0], [21.1, -157.0], [21.1, -156.9]]
    only = pin('bigisland', 'North Kohala', 0)
    apply('bigisland',
          { 'op' => 'region-add', 'name' => 'New: place', 'color' => '#0a7d00', 'polygon' => ring },
          { 'op' => 'region-update', 'name' => 'South Hilo', 'set' => { 'name' => 'Hilo' } },
          { 'op' => 'pin-update', 'pin' => only, 'set' => { 'region' => 'New: place' } },
          { 'op' => 'region-delete', 'name' => 'North Kohala' })
    after = maps('bigisland')
    assert_equal ['Puna/Volcano', 'Hilo', 'South Kohala', 'North Kona', 'South Kona', 'New: place'], after.keys
    assert_equal 'rgb(10,125,0)', after['New: place']['polygonColor']
    assert_equal '0A7D00', after['New: place']['markerColor']
    assert_equal 4, after['New: place']['polygonCoords'].length
    assert_equal only['title'], after['New: place']['markers'][0]['title']
  end

  def test_a_region_keeps_its_place_when_its_pins_all_leave
    only = pin('bigisland', 'North Kohala', 0)
    apply('bigisland', { 'op' => 'pin-delete', 'pin' => only })
    assert_equal [], maps('bigisland')['North Kohala']['markers']
    apply('bigisland', { 'op' => 'pin-add', 'region' => 'North Kohala', 'set' => { 'title' => 'Back', 'coords' => [20.2, -155.8] } })
    assert_equal 'Back', maps('bigisland')['North Kohala']['markers'][0]['title']
  end

  def test_the_summary_is_written_and_cleared
    before = read('maui')
    apply('maui', { 'op' => 'summary', 'was' => '', 'text' => "Hello\n\n- one" })
    assert_equal "Hello\n\n- one\n", YAML.safe_load(read('maui')[/\A---\n(.*?\n)---/m, 1])['summary']
    apply('maui', { 'op' => 'summary', 'was' => "Hello\n\n- one", 'text' => '' })
    assert_equal before, read('maui')
  end

  def test_windows_line_endings_are_kept
    File.binwrite(path('maui'), read('maui').gsub("\n", "\r\n"))
    apply('maui', { 'op' => 'pin-delete', 'pin' => pin('maui', 'West Maui', 0) })
    raw = File.binread(path('maui'))
    assert_equal raw.count("\n"), raw.scan("\r\n").length
  end

  def test_edits_that_collide_with_someone_elses_are_refused
    ref = pin('oahu', 'Honolulu', 0)
    refute_applied(/changed by someone else/, 'oahu',
                   { 'op' => 'pin-update', 'pin' => ref, 'was' => { 'description' => 'something older' }, 'set' => { 'description' => 'new' } })
    refute_applied(/changed or removed/, 'oahu', { 'op' => 'pin-delete', 'pin' => ref.merge('title' => 'Gone') })
  end

  def test_unsafe_text_is_refused
    refute_applied(/< > or "/, 'oahu', add('title' => 'a" onclick="alert(1)'))
    refute_applied(/< > or "/, 'oahu', add('title' => '<img src=x>'))
    refute_applied(/HTML/, 'oahu', add('description' => 'hi <script>alert(1)</script>'))
    refute_applied(/template code/, 'oahu', add('description' => 'hi{: onclick="alert(1)"}'))
    refute_applied(/template code/, 'oahu', add('description' => '{{ site.github }}'))
    refute_applied(/isn't http/, 'oahu', add('description' => '[x](javascript:alert(1))'))
    refute_applied(/isn't http/, 'oahu', add('description' => "[x][y]\n\n[y]: javascript:alert(1)"))
    refute_applied(/embed images/, 'oahu', add('description' => '![x](https://example.com/x.png)'))
    refute_applied(/invalid link/, 'oahu', add('links' => ['javascript:alert(1)']))
    refute_applied(/invalid link/, 'oahu', add('links' => ['https://a.com/" onclick="x']))
    refute_applied(/image/, 'oahu', add('image' => '../../_config.yml'))
    refute_applied(/image/, 'oahu', add('image' => 'not-there.jpg'))
    refute_applied(/not in Hawaii/, 'oahu', add('coords' => [40.7, -74.0]))
    assert_raises(SubmissionError) { apply('../secrets', add({})) }
  end

  def test_links_that_open_a_new_tab_are_allowed
    text = 'See [this](https://example.com/){:target="_blank"}.'
    apply('oahu', add('description' => text))
    assert_equal text, maps('oahu')['Honolulu']['markers'].last['description']
  end
end
