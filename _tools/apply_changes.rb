#!/usr/bin/env ruby
# frozen_string_literal: true

# Applies a map submission (JSON, written by the /edit/ page) to _maps/<map>.md.
#
#   ruby _tools/apply_changes.rb _submissions/<id>.json
#
# Only the lines a change touches are rewritten: everything else in the file,
# comments and spacing included, is carried over exactly as it was. The result
# is parsed again before it is saved, and nothing is saved unless it reads back
# as exactly what was meant.
#
# Submissions come from the public, and this site's templates print titles and
# descriptions as raw HTML, so this file is also where unsafe text is refused.
# Needs nothing but Ruby itself.

require 'json'
require 'yaml'

class SubmissionError < StandardError; end

# The rules submitted text has to follow. edit/js/rules.js has the same ones, so
# that people are told while typing; these are the ones that count.
module Rules
  TITLE_MAX = 200
  CATEGORY_MAX = 60
  DESCRIPTION_MAX = 2000
  SUMMARY_MAX = 4000
  LINK_MAX = 2000
  REGION_NAME_MAX = 60
  REGION_MAX = 24
  VERTICES = (3..200).freeze
  LAT = (18.0..29.0).freeze
  LNG = (-179.0..-154.0).freeze
  IMAGE = /\A[a-z0-9][a-z0-9_-]*\.(?:jpe?g|png|webp)\z/i.freeze
  LINK = %r{\Ahttps?://[^\s"'<>`{}\\]+\z}i.freeze
  NEW_TAB = '{:target="_blank"}'

  module_function

  def fail!(message)
    raise SubmissionError, message
  end

  # One line that ends up inside HTML attributes: titles, names, categories.
  def label(value, what, max)
    fail!("#{what} is missing") unless value.is_a?(String) && !value.strip.empty?
    text = value.strip
    fail!("#{what} is longer than #{max} characters") if text.length > max
    fail!("#{what} can't contain line breaks or control characters") if text.match?(/[[:cntrl:]]/)
    fail!(%(#{what} can't contain < > or ")) if text.match?(/[<>"]/)
    fail!("#{what} can't contain template code") if text.match?(/\{[{%:]/)
    text
  end

  # Markdown shown on the page. Kramdown passes HTML, attributes ({: onclick=…})
  # and javascript: links straight through, so none of those may get in.
  def markdown(value, what, max)
    fail!("#{what} is not text") unless value.is_a?(String)
    text = value.gsub(/\r\n?/, "\n").strip
    fail!("#{what} is longer than #{max} characters") if text.length > max
    fail!("#{what} contains control characters") if text.match?(/[[:cntrl:]&&[^\n]]/)
    fail!("#{what} can't contain HTML") if text.match?(%r{<[a-z/!?]}i)
    fail!("#{what} can't contain template code") if text.gsub(NEW_TAB, '').match?(/\{[{%:]/)
    fail!("#{what} can't embed images") if text.include?('![')
    targets = text.scan(/\]\(\s*([^)\s]*)/).flatten + text.scan(/^\s*\[[^\]]+\]:\s*(\S*)/).flatten
    fail!("#{what} has a link that isn't http or https") unless targets.all? { |t| t.match?(%r{\Ahttps?://}i) }
    text
  end

  def coords(value, what)
    ok = value.is_a?(Array) && value.length == 2 && value.all? { |n| n.is_a?(Numeric) && n.to_f.finite? }
    fail!("#{what} has no valid location") unless ok
    fail!("#{what} is not in Hawaii") unless LAT.cover?(value[0]) && LNG.cover?(value[1])
    value.map(&:to_f)
  end

  def links(value, what)
    fail!("#{what} has an invalid link") unless value.is_a?(Array) && value.length <= 10 &&
                                                value.all? { |l| l.is_a?(String) && l.length <= LINK_MAX && l.match?(LINK) }
    value
  end

  def polygon(value, what)
    ok = value.is_a?(Array) && VERTICES.cover?(value.length)
    fail!("#{what} needs between #{VERTICES.min} and #{VERTICES.max} points") unless ok
    value.map { |point| coords(point, what) }
  end
end

# Writing values the way the map files already do.
module Yamlish
  module_function

  def scalar(text)
    plain = text.match?(/\A[[:alpha:]]/) && (YAML.safe_load("k: #{text}") rescue nil) == { 'k' => text }
    plain ? text : JSON.generate(text)
  end

  # Lines for `key: value`; `first` goes before the key and `pad` before the rest.
  def pair(key, value, first, pad)
    case value
    when Array
      return ["#{first}#{key}: [#{value.map { |n| number(n) }.join(', ')}]"] if value.first.is_a?(Numeric)

      ["#{first}#{key}:"] + value.map { |item| "#{pad}  - #{scalar(item)}" }
    else
      return ["#{first}#{key}: #{scalar(value)}"] unless value.include?("\n")

      ["#{first}#{key}: |"] + value.split("\n").map { |line| line.strip.empty? ? '' : "#{pad}  #{line.rstrip}" }
    end
  end

  def number(value)
    format('%.7f', value).sub(/0+\z/, '').sub(/\.\z/, '.0')
  end
end

# A run of lines holding one `key: value`, kept as text until it is changed.
Segment = Struct.new(:key, :lines)

# A YAML mapping as its Segments, so one key can be replaced on its own.
class Block
  attr_reader :segments, :data
  attr_accessor :tail

  def initialize(segments, data, first, pad)
    @segments = segments
    @data = data
    @first = first
    @pad = pad
    @tail = []
  end

  def set(key, value, before: nil)
    index = @segments.index { |s| s.key == key }
    if value.nil?
      @segments.delete_at(index) if index
      @data.delete(key)
      return
    end
    @data[key] = value
    lines = Yamlish.pair(key, value, @pad, @pad)
    if index
      @segments[index].lines = lines
    else
      at = before && @segments.index { |s| s.key == before }
      @segments.insert(at || @segments.length, Segment.new(key, lines))
    end
  end

  # The first key of a list item sits on the dash; whichever that is now.
  def lines
    out = @segments.flat_map(&:lines)
    out[0] = @first + out[0][@first.length..] if out[0]
    out + @tail
  end
end

class Region
  attr_accessor :name, :markers, :tail
  attr_reader :block

  def initialize(name, name_line, block, markers)
    @name = name
    @original_name = name
    @name_line = name_line
    @block = block
    @markers = markers
    @tail = []
  end

  def polygon=(points)
    ring = points + [points.first]
    lines = ring.flat_map { |lat, lng| ["      - lat: #{Yamlish.number(lat)}", "        lng: #{Yamlish.number(lng)}"] }
    segment = @block.segments.find { |s| s.key == 'polygonCoords' }
    @block.segments << (segment = Segment.new('polygonCoords', [])) unless segment
    segment.lines = ['    polygonCoords:'] + lines
    @block.data['polygonCoords'] = ring.map { |lat, lng| { 'lat' => lat, 'lng' => lng } }
  end

  def lines
    head = @name == @original_name && @name_line ? @name_line : "  #{Yamlish.scalar(@name)}:"
    list = @markers.empty? ? ['    markers: []'] : ['    markers:'] + @markers.flat_map(&:lines)
    [head] + @block.lines + list + @tail
  end

  def data
    @block.data.merge('markers' => @markers.map(&:data))
  end
end

class MapFile
  attr_reader :regions, :header

  def initialize(text)
    @eol = text.include?("\r\n") ? "\r\n" : "\n"
    match = text.gsub("\r\n", "\n").match(/\A---\n(.*?\n)---[ \t]*(\n.*)?\z/m)
    raise SubmissionError, 'the map file has no front matter' unless match

    @lines = match[1].lines(chomp: true)
    @body = match[2].to_s
    read
  end

  def to_s
    lines = @header.lines + ['maps:'] + @regions.flat_map(&:lines)
    "---\n#{lines.join("\n")}\n---#{@body}".gsub("\n", @eol)
  end

  def data
    @header.data.merge('maps' => @regions.to_h { |r| [r.name, r.data] })
  end

  private

  def read
    root = Psych.parse(@lines.join("\n") + "\n").root
    all = root.to_ruby
    pairs = root.children.each_slice(2).to_a
    unless pairs.last && pairs.last[0].value == 'maps' && all['maps'].is_a?(Hash)
      raise SubmissionError, "the map file's last setting must be `maps:`"
    end

    maps_line = pairs.last[0].start_line
    head = segments(pairs[0..-2], maps_line, 0)
    @header = Block.new(head, all.reject { |k, _| k == 'maps' }, '', '')
    @regions = read_regions(pairs.last[1], all['maps'])
  end

  def read_regions(node, data)
    pairs = node.children.each_slice(2).to_a
    pairs.each_with_index.map do |(key, value), i|
      finish = i + 1 < pairs.length ? pairs[i + 1][0].start_line : @lines.length
      read_region(key, value, data[key.to_ruby], finish)
    end
  end

  def read_region(key, value, data, finish)
    pairs = value.children.each_slice(2).to_a
    markers = pairs.last if pairs.last[0].value == 'markers'
    if !markers && data.key?('markers')
      raise SubmissionError, "in #{key.value}, `markers:` must be the last setting"
    end

    settings = markers ? pairs[0..-2] : pairs
    block = Block.new(segments(settings, markers ? markers[0].start_line : finish, 4),
                      data.reject { |k, _| k == 'markers' }, '    ', '    ')
    items = markers ? read_markers(markers[1], data['markers'], finish) : []
    region = Region.new(key.to_ruby, @lines[key.start_line], block, items)
    # The blank line between two regions belongs to neither's last marker.
    if items.any?
      region.tail = items.last.tail
      items.last.tail = []
    end
    region
  end

  def read_markers(node, data, finish)
    return [] unless node.is_a?(Psych::Nodes::Sequence)

    node.children.each_with_index.map do |item, i|
      stop = i + 1 < node.children.length ? node.children[i + 1].start_line : finish
      marker = Block.new(segments(item.children.each_slice(2).to_a, stop, 8), data[i], '      - ', '        ')
      last = marker.segments.last.lines
      marker.tail.unshift(last.pop) while last.length > 1 && last.last.strip.empty?
      marker
    end
  end

  # A pair's lines run from its key to the next one's. A list item's first key
  # has "- " in front of it, which `pad` normalises away; Block#lines adds it back.
  def segments(pairs, stop, pad)
    pairs.each_with_index.map do |(key, _), i|
      finish = i + 1 < pairs.length ? pairs[i + 1][0].start_line : stop
      lines = @lines[key.start_line...finish].dup
      lines[0] = (' ' * pad) + lines[0][key.start_column..] if i.zero? && pad == 8
      Segment.new(key.value, lines)
    end
  end
end

class Submission
  NEW_KEYS = %w[title coords image category description links].freeze

  def initialize(json, root)
    @json = json
    @root = root
    Rules.fail!('unknown submission format') unless json.is_a?(Hash) && json['version'] == 1
    Rules.fail!('no map named') unless json['map'].to_s.match?(/\A[a-z0-9-]+\z/)
    Rules.fail!('nothing was changed') unless json['changes'].is_a?(Array) && json['changes'].any?
  end

  def path
    File.join(@root, '_maps', "#{@json['map']}.md")
  end

  def apply
    Rules.fail!("there is no map called #{@json['map']}") unless File.file?(path)
    @map = MapFile.new(File.read(path, mode: 'rb', encoding: 'UTF-8'))
    # Changes name a pin by what it was when the person opened the page, so
    # they are looked up here once, before any change can alter a title.
    @pins = @map.regions.flat_map(&:markers).group_by { |m| [m.data['title'], m.data['coords'].map { |n| n.to_f.round(6) }] }
    @added = {}
    @json['changes'].each { |change| apply_change(change) }
    save
  end

  private

  def apply_change(change)
    Rules.fail!('a change is malformed') unless change.is_a?(Hash)
    case change['op']
    when 'region-add' then add_region(change)
    when 'region-update' then update_region(change)
    when 'region-delete' then delete_region(change)
    when 'pin-add' then add_pin(change)
    when 'pin-update' then update_pin(change)
    when 'pin-delete'
      marker = pin(change['pin'])
      unchanged!(marker, change['was'])
      region_of(marker).markers.delete_if { |m| m.equal?(marker) }
    when 'order' then order(change)
    when 'summary' then summary(change)
    else Rules.fail!("unknown change #{change['op'].inspect}")
    end
  end

  def region(name)
    @map.regions.find { |r| r.name == name } || Rules.fail!("the region #{name.inspect} is no longer on the map")
  end

  def region_of(marker)
    @map.regions.find { |r| r.markers.any? { |m| m.equal?(marker) } } ||
      Rules.fail!("#{marker.data['title']} was removed twice")
  end

  def pin(ref)
    Rules.fail!('a change names no pin') unless ref.is_a?(Hash)
    return @added.fetch(ref['key']) { Rules.fail!('a change names an unknown new pin') } if ref['key']

    at = ref['coords'].is_a?(Array) ? ref['coords'].map { |n| n.to_f.round(6) } : nil
    found = @pins[[ref['title'], at]] || []
    return found.first if found.length == 1

    Rules.fail!("#{ref['title'].inspect} #{found.empty? ? 'has been changed or removed since this was submitted' : 'is on the map twice in the same spot'}")
  end

  # Two people editing one field at once: the second is refused, not merged.
  def unchanged!(marker, was)
    (was || {}).each do |key, value|
      next if normal(marker.data[key]) == normal(value)

      Rules.fail!("the #{key} of #{marker.data['title'].inspect} was changed by someone else since this was submitted")
    end
  end

  def normal(value)
    value.is_a?(String) ? value.strip : value
  end

  def fields(set, title)
    Rules.fail!("#{title} has no changes") unless set.is_a?(Hash)
    out = {}
    out['title'] = Rules.label(set['title'], 'A title', Rules::TITLE_MAX) if set.key?('title')
    out['coords'] = Rules.coords(set['coords'], title) if set.key?('coords')
    if set.key?('category')
      out['category'] = set['category'] && Rules.label(set['category'], "The category of #{title}", Rules::CATEGORY_MAX)
    end
    if set.key?('description')
      text = set['description'] && Rules.markdown(set['description'], "The description of #{title}", Rules::DESCRIPTION_MAX)
      out['description'] = text.to_s.empty? ? nil : text
    end
    out['image'] = set['image'] && image(set['image'], title) if set.key?('image')
    if set.key?('links')
      links = Rules.links(set['links'] || [], title)
      out['links'] = links.empty? ? nil : links
    end
    out
  end

  def image(name, title)
    ok = name.is_a?(String) && name.match?(Rules::IMAGE) && File.file?(File.join(@root, 'assets', 'img', name))
    ok ? name : Rules.fail!("the image for #{title} is missing")
  end

  def add_pin(change)
    set = fields(change['set'], 'A new pin')
    Rules.fail!('a new pin needs a title and a location') unless set['title'] && set['coords']
    marker = Block.new([], {}, '      - ', '        ')
    NEW_KEYS.each { |key| marker.set(key, set[key]) if set[key] }
    region(change['region']).markers << marker
    @added[change['key']] = marker if change['key']
  end

  def update_pin(change)
    marker = pin(change['pin'])
    unchanged!(marker, change['was'])
    set = change['set'] || {}
    from = region_of(marker)
    if set['region'] && set['region'] != from.name
      to = region(set['region'])
      from.markers.delete_if { |m| m.equal?(marker) }
      to.markers << marker
    end
    fields(set, marker.data['title'].inspect).each { |key, value| marker.set(key, value) }
  end

  def order(change)
    target = region(change['region'])
    Rules.fail!('an order names no pins') unless change['pins'].is_a?(Array)
    wanted = change['pins'].map { |ref| pin(ref) }
    rank = {}.compare_by_identity
    wanted.each_with_index { |marker, i| rank[marker] ||= i }
    # Pins this person never saw keep their places at the end.
    target.markers = target.markers.each_with_index.sort_by { |m, i| [rank[m] || rank.size, i] }.map(&:first)
  end

  def add_region(change)
    name = new_region_name(change['name'])
    Rules.fail!("a map can have at most #{Rules::REGION_MAX} regions") if @map.regions.length >= Rules::REGION_MAX
    color = change['color'].to_s.match(/\A#(\h{2})(\h{2})(\h{2})\z/) || Rules.fail!("the region #{name} has no colour")
    rgb = "rgb(#{color.captures.map(&:hex).join(',')})"
    hex = color.captures.join.upcase
    block = Block.new([Segment.new('polygonColor', [%(    polygonColor: "#{rgb}")])], { 'polygonColor' => rgb }, '    ', '    ')
    added = Region.new(name, nil, block, [])
    added.polygon = Rules.polygon(change['polygon'], "The region #{name}")
    block.segments << Segment.new('markerColor', [%(    markerColor: "#{hex}")])
    block.data['markerColor'] = hex
    @map.regions << added
  end

  def update_region(change)
    target = region(change['name'])
    set = change['set'] || {}
    target.name = new_region_name(set['name']) if set['name'] && set['name'] != target.name
    target.polygon = Rules.polygon(set['polygon'], "The region #{target.name}") if set['polygon']
  end

  def new_region_name(value)
    name = Rules.label(value, 'A region name', Rules::REGION_NAME_MAX)
    # `overview` is what the map page calls the whole map.
    Rules.fail!("there is already a region called #{name}") if name == 'overview' || @map.regions.any? { |r| r.name == name }
    name
  end

  def delete_region(change)
    target = region(change['name'])
    Rules.fail!("#{target.name} still has pins in it") if target.markers.any?
    Rules.fail!('a map needs at least one region') if @map.regions.length == 1
    @map.regions.delete(target)
  end

  def summary(change)
    text = Rules.markdown(change['text'].to_s, 'The summary', Rules::SUMMARY_MAX)
    unchanged = @map.header.data['summary'].to_s.strip == change['was'].to_s.strip
    Rules.fail!('the summary was changed by someone else since this was submitted') unless unchanged
    @map.header.set('summary', text.empty? ? nil : text)
  end

  def save
    text = @map.to_s
    front = text.gsub("\r\n", "\n")[/\A---\n(.*?\n)---/m, 1]
    unless comparable(YAML.safe_load(front)) == comparable(@map.data)
      Rules.fail!('the result did not read back correctly, so nothing was saved')
    end
    File.binwrite(path, text)
  end

  def comparable(value)
    case value
    when Hash then value.map { |k, v| [k, comparable(v)] }
    when Array then value.map { |v| comparable(v) }
    when Numeric then value.to_f.round(6)
    else normal(value)
    end
  end
end

if $PROGRAM_NAME == __FILE__
  abort 'usage: apply_changes.rb <submission.json> ...' if ARGV.empty?
  ARGV.each do |file|
    submission = JSON.parse(File.read(file, encoding: 'UTF-8'))
    Submission.new(submission, File.expand_path('..', __dir__)).apply
    File.delete(file)
    puts "Applied #{file} to _maps/#{submission['map']}.md"
  rescue SubmissionError, JSON::ParserError => e
    abort "Could not apply this submission: #{e.message}"
  end
end
